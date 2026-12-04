<?php
// ============================================================================
// DigitalDocs Solutions - Sovereign API Backend (PHP 8.5 / MySQL 8.4)
// VPS: 31.70.158.23 | Domain: dds.digitds.cloud
// ============================================================================

require_once __DIR__ . '/../config/database.php';

// --- CORS HEADERS ---
$allowedOrigins = [
    'https://digitds.cloud',
    'https://www.digitds.cloud',
    'https://resiliner-dds.vercel.app',
    'http://localhost:3000',
    'http://localhost:3001'
];
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if ($origin !== '') {
    if (!in_array($origin, $allowedOrigins, true)) {
        http_response_code(403);
        echo json_encode(["error" => "Origine non autorisée"]);
        exit;
    }
    header("Access-Control-Allow-Origin: " . $origin);
    header("Vary: Origin");
}
header("Access-Control-Allow-Credentials: true");
header("Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, x-api-key, X-Requested-With, apikey");

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

header("Content-Type: application/json; charset=UTF-8");

// --- HELPER FUNCTIONS ---
function jsonResponse($data, $statusCode = 200) {
    http_response_code($statusCode);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function getJsonInput() {
    $raw = file_get_contents('php://input');
    return json_decode($raw, true) ?: [];
}

function normalizeDbValue($value) {
    if (is_array($value)) {
        return json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }
    if (is_bool($value)) return $value ? 1 : 0;
    return $value;
}

function generateUuid() {
    $bytes = random_bytes(16);
    $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
    $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
    $hex = bin2hex($bytes);

    return sprintf(
        '%s-%s-%s-%s-%s',
        substr($hex, 0, 8),
        substr($hex, 8, 4),
        substr($hex, 12, 4),
        substr($hex, 16, 4),
        substr($hex, 20)
    );
}

function requireApiServiceKey() {
    $serviceKey = getenv('DDS_API_SERVICE_KEY');
    if (!$serviceKey) {
        jsonResponse(["error" => "Service interne non configuré"], 503);
    }

    $headers = getallheaders();
    $authorization = $headers['Authorization'] ?? $headers['authorization'] ?? ($_SERVER['HTTP_AUTHORIZATION'] ?? '');
    $providedKey = is_string($authorization) && str_starts_with($authorization, 'Bearer ')
        ? substr($authorization, 7)
        : '';
    if ($providedKey === '' || !hash_equals($serviceKey, $providedKey)) {
        jsonResponse(["error" => "Non autorisé"], 401);
    }
}

function getAuthClientIp($trustInternalForwardedIp = false) {
    if ($trustInternalForwardedIp) {
        $forwardedIp = $_SERVER['HTTP_X_DDS_CLIENT_IP'] ?? '';
        if (is_string($forwardedIp) && filter_var($forwardedIp, FILTER_VALIDATE_IP)) {
            return $forwardedIp;
        }
    }

    $remoteIp = $_SERVER['REMOTE_ADDR'] ?? '';
    return is_string($remoteIp) && filter_var($remoteIp, FILTER_VALIDATE_IP)
        ? $remoteIp
        : 'unknown';
}

function consumeAuthRateLimit($pdo, $scope, $identifier, $maxAttempts, $windowSeconds) {
    $keyHash = hash_hmac('sha256', $scope . ':' . $identifier, JWT_SECRET);
    $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $nowValue = $now->format('Y-m-d H:i:s');

    try {
        $pdo->beginTransaction();
        $insert = $pdo->prepare(
            "INSERT IGNORE INTO auth_rate_limits (scope, key_hash, attempts, window_started_at) VALUES (?, ?, 0, ?)"
        );
        $insert->execute([$scope, $keyHash, $nowValue]);

        $select = $pdo->prepare(
            "SELECT attempts, window_started_at FROM auth_rate_limits WHERE scope = ? AND key_hash = ? FOR UPDATE"
        );
        $select->execute([$scope, $keyHash]);
        $record = $select->fetch();
        if (!$record) {
            throw new RuntimeException('Rate limit record could not be loaded.');
        }

        $windowStartedAt = strtotime($record['window_started_at'] . ' UTC');
        if ($windowStartedAt === false || $windowStartedAt <= $now->getTimestamp() - $windowSeconds) {
            $attempts = 1;
            $windowStartedAtValue = $nowValue;
        } else {
            $attempts = (int) $record['attempts'] + 1;
            $windowStartedAtValue = $record['window_started_at'];
        }

        $update = $pdo->prepare(
            "UPDATE auth_rate_limits SET attempts = ?, window_started_at = ? WHERE scope = ? AND key_hash = ?"
        );
        $update->execute([$attempts, $windowStartedAtValue, $scope, $keyHash]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }

    if (random_int(1, 100) === 1) {
        $cleanup = $pdo->prepare(
            "DELETE FROM auth_rate_limits WHERE window_started_at < ?"
        );
        $cleanup->execute([$now->modify('-2 days')->format('Y-m-d H:i:s')]);
    }

    return $attempts <= $maxAttempts;
}

function enforceAuthRateLimit($pdo, $scope, $identifier, $maxAttempts, $windowSeconds) {
    if (!consumeAuthRateLimit($pdo, $scope, $identifier, $maxAttempts, $windowSeconds)) {
        header('Retry-After: ' . $windowSeconds);
        jsonResponse([
            "error" => "Trop de tentatives. Réessayez plus tard.",
            "code" => "RATE_LIMITED"
        ], 429);
    }
}

function createToken($user) {
    if (JWT_SECRET === '') {
        jsonResponse(["error" => "Configuration d'authentification manquante"], 503);
    }
    $header = base64_encode(json_encode(['alg' => 'HS256', 'typ' => 'JWT']));
    $payload = base64_encode(json_encode([
        'sub' => $user['id'],
        'email' => $user['email'],
        'role' => $user['role'] ?? 'user',
        'exp' => time() + (86400 * 30), // 30 days
        'iat' => time()
    ]));
    $sig = hash_hmac('sha256', "$header.$payload", JWT_SECRET);
    return "$header.$payload.$sig";
}

function getAuthUser() {
    if (JWT_SECRET === '') {
        jsonResponse(["error" => "Configuration d'authentification manquante"], 503);
    }
    $headers = getallheaders();
    $authHeader = $headers['Authorization'] ?? $headers['authorization'] ?? '';
    if (empty($authHeader) && isset($_COOKIE['dds_session_token'])) {
        $authHeader = 'Bearer ' . $_COOKIE['dds_session_token'];
    }
    if (!str_starts_with($authHeader, 'Bearer ')) {
        return null;
    }
    $token = substr($authHeader, 7);
    $parts = explode('.', $token);
    if (count($parts) !== 3) return null;

    list($header, $payload, $sig) = $parts;
    $expectedSig = hash_hmac('sha256', "$header.$payload", JWT_SECRET);
    if (!hash_equals($expectedSig, $sig)) return null;

    $data = json_decode(base64_decode($payload), true);
    if (!$data || !isset($data['sub']) || ($data['exp'] ?? 0) < time()) {
        return null;
    }

    $pdo = getDbConnection();
    $stmt = $pdo->prepare("SELECT id, email, role, email_verified_at FROM users WHERE id = ?");
    $stmt->execute([$data['sub']]);
    $user = $stmt->fetch();
    if ($user && strcasecmp((string) $user['email'], ADMIN_EMAIL) !== 0 && empty($user['email_verified_at'])) {
        return null;
    }
    return $user ?: null;
}

function isManager($user) {
    return $user && ($user['role'] ?? '') === 'manager';
}

function createDownloadSignature($documentId, $expiresAt) {
    if (JWT_SECRET === '') {
        jsonResponse(["error" => "Configuration de signature manquante"], 503);
    }
    return hash_hmac('sha256', $documentId . '.' . $expiresAt, JWT_SECRET);
}

function resolveStoredDocumentPath($storageDir, $storedPath) {
    if (!is_string($storedPath) || $storedPath === '') {
        return null;
    }
    $storageRoot = realpath($storageDir);
    $filePath = realpath($storageDir . DIRECTORY_SEPARATOR . $storedPath);
    if (!$storageRoot || !$filePath || !str_starts_with($filePath, $storageRoot . DIRECTORY_SEPARATOR)) {
        return null;
    }
    return $filePath;
}

// --- ROUTING ---
$requestUri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$method = $_SERVER['REQUEST_METHOD'];

// Strip prefix if any
$path = preg_replace('#^/api#', '', $requestUri);
$path = rtrim($path, '/');
if (empty($path)) $path = '/';

// 1. HEALTH CHECK
if ($path === '/health' && $method === 'GET') {
    try {
        $pdo = getDbConnection();
        $stmt = $pdo->query("SELECT 1");
        jsonResponse([
            "status" => "ok",
            "service" => "DigitalDocs Solutions Sovereign API",
            "database" => "connected",
            "domain" => "dds.digitds.cloud",
            "timestamp" => date('c')
        ]);
    } catch (Exception $e) {
        jsonResponse(["status" => "error", "message" => $e->getMessage()], 500);
    }
}

// 2. AUTH: INTERNAL SIGNUP
if ($path === '/internal/auth/signup' && $method === 'POST') {
    requireApiServiceKey();
    if (JWT_SECRET === '') {
        jsonResponse(["error" => "Configuration d'authentification manquante"], 503);
    }

    $pdo = getDbConnection();
    enforceAuthRateLimit($pdo, 'signup_ip', getAuthClientIp(true), 10, 3600);

    $input = getJsonInput();
    $emailInput = $input['email'] ?? '';
    $password = $input['password'] ?? '';

    if (!is_string($emailInput)) {
        jsonResponse(["error" => "Adresse email invalide"], 400);
    }
    $email = strtolower(trim($emailInput));
    if (empty($email) || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jsonResponse(["error" => "Adresse email invalide"], 400);
    }
    if (!is_string($password) || strlen($password) < 6) {
        jsonResponse(["error" => "Le mot de passe doit comporter au moins 6 caractères"], 400);
    }
    if (in_array($email, [ADMIN_EMAIL, 'adiopa@yahoo.fr'], true)) {
        jsonResponse(["error" => "Le compte administrateur ne peut pas être créé par inscription publique"], 403);
    }

    enforceAuthRateLimit($pdo, 'signup_email', $email, 3, 3600);

    $stmt = $pdo->prepare("SELECT id FROM users WHERE email = ?");
    $stmt->execute([$email]);
    if ($stmt->fetch()) {
        jsonResponse(["created" => false]);
    }

    $userId = generateUuid();
    $role = 'user';
    $hash = password_hash($password, PASSWORD_BCRYPT);
    $verificationToken = bin2hex(random_bytes(32));

    try {
        $pdo->beginTransaction();
        $stmt = $pdo->prepare("INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, ?, ?)");
        $stmt->execute([$userId, $email, $hash, $role]);

        $stmtQ = $pdo->prepare("INSERT INTO user_quotas (user_id, quota_limit_bytes, used_bytes) VALUES (?, ?, 0)");
        $stmtQ->execute([$userId, 2097152]);

        $stmtToken = $pdo->prepare(
            "INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)"
        );
        $stmtToken->execute([
            $userId,
            hash('sha256', $verificationToken),
            gmdate('Y-m-d H:i:s', time() + 86400)
        ]);
        $pdo->commit();
    } catch (PDOException $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        if ($e->getCode() === '23000') {
            jsonResponse(["created" => false]);
        }
        throw $e;
    }

    jsonResponse([
        "created" => true,
        "email" => $email,
        "verification_token" => $verificationToken
    ]);
}

// 3. AUTH: RESEND VERIFICATION (internal)
if ($path === '/internal/auth/resend-verification' && $method === 'POST') {
    requireApiServiceKey();
    if (JWT_SECRET === '') {
        jsonResponse(["error" => "Configuration d'authentification manquante"], 503);
    }

    $pdo = getDbConnection();
    enforceAuthRateLimit($pdo, 'resend_ip', getAuthClientIp(true), 20, 3600);
    $input = getJsonInput();
    $emailInput = $input['email'] ?? '';
    if (!is_string($emailInput)) {
        jsonResponse(["error" => "Adresse email invalide"], 400);
    }
    $email = strtolower(trim($emailInput));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jsonResponse(["error" => "Adresse email invalide"], 400);
    }

    enforceAuthRateLimit($pdo, 'resend_email_minute', $email, 1, 60);
    enforceAuthRateLimit($pdo, 'resend_email_day', $email, 5, 86400);

    $pdo->beginTransaction();
    $stmt = $pdo->prepare("SELECT id, email, role, email_verified_at FROM users WHERE email = ? FOR UPDATE");
    $stmt->execute([$email]);
    $user = $stmt->fetch();
    if (
        !$user ||
        strcasecmp((string) $user['email'], ADMIN_EMAIL) === 0 ||
        !empty($user['email_verified_at'])
    ) {
        $pdo->commit();
        jsonResponse(["should_send" => false]);
    }

    $verificationToken = bin2hex(random_bytes(32));
    $delete = $pdo->prepare("DELETE FROM email_verification_tokens WHERE user_id = ?");
    $delete->execute([$user['id']]);
    $insert = $pdo->prepare(
        "INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)"
    );
    $insert->execute([
        $user['id'],
        hash('sha256', $verificationToken),
        gmdate('Y-m-d H:i:s', time() + 86400)
    ]);
    $pdo->commit();

    jsonResponse([
        "should_send" => true,
        "email" => $email,
        "verification_token" => $verificationToken
    ]);
}

// 4. AUTH: VERIFY EMAIL
if ($path === '/auth/verify-email' && $method === 'POST') {
    if (JWT_SECRET === '') {
        jsonResponse(["error" => "Configuration d'authentification manquante"], 503);
    }
    $pdo = getDbConnection();
    $clientIp = getAuthClientIp();
    enforceAuthRateLimit($pdo, 'verify_ip', $clientIp, 30, 3600);

    $input = getJsonInput();
    $token = $input['token'] ?? '';
    if (!is_string($token) || !preg_match('/^[a-f0-9]{64}$/', $token)) {
        jsonResponse([
            "error" => "Ce lien de confirmation est invalide ou a expiré.",
            "code" => "VERIFICATION_INVALID"
        ], 400);
    }
    enforceAuthRateLimit($pdo, 'verify_token', hash('sha256', $token), 5, 3600);

    $pdo->beginTransaction();
    $stmt = $pdo->prepare(
        "SELECT user_id FROM email_verification_tokens WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP() FOR UPDATE"
    );
    $stmt->execute([hash('sha256', $token)]);
    $verification = $stmt->fetch();
    if (!$verification) {
        $pdo->rollBack();
        jsonResponse([
            "error" => "Ce lien de confirmation est invalide ou a expiré.",
            "code" => "VERIFICATION_INVALID"
        ], 400);
    }

    $update = $pdo->prepare(
        "UPDATE users SET email_verified_at = UTC_TIMESTAMP() WHERE id = ? AND email <> ? AND email_verified_at IS NULL"
    );
    $update->execute([$verification['user_id'], ADMIN_EMAIL]);
    $delete = $pdo->prepare("DELETE FROM email_verification_tokens WHERE user_id = ?");
    $delete->execute([$verification['user_id']]);
    $pdo->commit();

    jsonResponse(["verified" => true]);
}

// Public signup is disabled; account creation must pass through the mail-sending server route.
if ($path === '/auth/signup' && $method === 'POST') {
    jsonResponse(["error" => "Utilisez le formulaire d'inscription du site."], 410);
}

// 5. AUTH: LOGIN
if ($path === '/auth/login' && $method === 'POST') {
    if (JWT_SECRET === '') {
        jsonResponse(["error" => "Configuration d'authentification manquante"], 503);
    }
    $input = getJsonInput();
    $emailInput = $input['email'] ?? '';
    $password = $input['password'] ?? '';

    $pdo = getDbConnection();
    $clientIp = getAuthClientIp();
    enforceAuthRateLimit($pdo, 'login_ip', $clientIp, 30, 900);

    if (!is_string($emailInput) || trim($emailInput) === '') {
        jsonResponse(["error" => "Email requis"], 400);
    }
    $email = strtolower(trim($emailInput));
    if (!is_string($password) || $password === '') {
        enforceAuthRateLimit($pdo, 'login_pair', $email . ':' . $clientIp, 10, 900);
        jsonResponse(["error" => "Identifiants incorrects"], 401);
    }

    $stmt = $pdo->prepare("SELECT * FROM users WHERE email = ?");
    $stmt->execute([$email]);
    $user = $stmt->fetch();

    if (!$user) {
        enforceAuthRateLimit($pdo, 'login_pair', $email . ':' . $clientIp, 10, 900);
        jsonResponse(["error" => "Identifiants incorrects"], 401);
    }

    if (
        !is_string($user['password_hash'] ?? null) ||
        $user['password_hash'] === '' ||
        !password_verify($password, $user['password_hash'])
    ) {
        enforceAuthRateLimit($pdo, 'login_pair', $email . ':' . $clientIp, 10, 900);
        jsonResponse(["error" => "Identifiants incorrects"], 401);
    }

    if (strcasecmp((string) $user['email'], ADMIN_EMAIL) !== 0 && empty($user['email_verified_at'])) {
        jsonResponse([
            "error" => "Votre adresse e-mail doit être confirmée avant la connexion.",
            "code" => "EMAIL_NOT_VERIFIED"
        ], 403);
    }

    $userData = [
        'id' => $user['id'],
        'email' => $user['email'],
        'role' => $user['role']
    ];

    $token = createToken($userData);
    jsonResponse([
        "user" => $userData,
        "access_token" => $token,
        "token_type" => "bearer",
        "expires_in" => 2592000,
        "session" => ["access_token" => $token, "token_type" => "bearer", "expires_in" => 2592000]
    ]);
}

// 6. AUTH: VERIFY ADMIN PIN
if ($path === '/auth/verify-pin' && $method === 'POST') {
    if (ADMIN_PIN === '') {
        jsonResponse(["valid" => false, "error" => "Le PIN administrateur n'est pas configuré côté serveur"], 503);
    }

    $input = getJsonInput();
    $pin = trim($input['pin'] ?? '');
    if ($pin !== '' && hash_equals(ADMIN_PIN, $pin)) {
        jsonResponse(["valid" => true, "message" => "Code PIN valide"]);
    } else {
        jsonResponse(["valid" => false, "error" => "Code PIN invalide"], 403);
    }
}

// 7. AUTH: CURRENT USER
if ($path === '/auth/user' && $method === 'GET') {
    $user = getAuthUser();
    if (!$user) {
        jsonResponse(["user" => null], 401);
    }
    jsonResponse(["user" => $user]);
}

// 8. AUTH: LOGOUT
if ($path === '/auth/logout' && $method === 'POST') {
    jsonResponse(["success" => true]);
}

// Internal server-to-server actions
if ($path === '/internal/invoices/create-paid' && $method === 'POST') {
    $serviceKey = getenv('DDS_API_SERVICE_KEY');
    if (!$serviceKey) jsonResponse(["error" => "Service interne non configuré"], 503);
    $headers = getallheaders();
    $authorization = $headers['Authorization'] ?? $headers['authorization'] ?? '';
    $providedKey = is_string($authorization) && str_starts_with($authorization, 'Bearer ')
        ? substr($authorization, 7)
        : '';
    if ($providedKey === '' || !hash_equals($serviceKey, $providedKey)) {
        jsonResponse(["error" => "Non autorisé"], 401);
    }

    $input = getJsonInput();
    $userId = $input['user_id'] ?? '';
    $invoiceNumber = $input['invoice_number'] ?? '';
    $description = $input['description'] ?? '';
    $amountCents = $input['amount_cents'] ?? null;
    $licenseId = $input['license_id'] ?? null;
    $metadata = $input['metadata'] ?? [];
    $sessionId = $input['stripe_session_id'] ?? '';
    if (
        !is_string($userId) || $userId === '' ||
        !is_string($invoiceNumber) || $invoiceNumber === '' || strlen($invoiceNumber) > 100 ||
        !is_string($description) || $description === '' ||
        !is_int($amountCents) || $amountCents < 0 ||
        !is_array($metadata) ||
        !is_string($sessionId) || strlen($sessionId) > 255 ||
        ($licenseId !== null && !is_string($licenseId))
    ) {
        jsonResponse(["error" => "Données de facture invalides"], 400);
    }
    if ($sessionId !== '') {
        $metadata['stripe_session_id'] = $sessionId;
    }

    $pdo = getDbConnection();
    $userCheck = $pdo->prepare("SELECT id FROM users WHERE id = ?");
    $userCheck->execute([$userId]);
    if (!$userCheck->fetch()) jsonResponse(["error" => "Utilisateur introuvable"], 404);

    if ($sessionId !== '') {
        $existing = $pdo->prepare(
            "SELECT * FROM invoices WHERE JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.stripe_session_id')) = ? LIMIT 1"
        );
        $existing->execute([$sessionId]);
        $invoice = $existing->fetch();
        if ($invoice) {
            if ($invoice['user_id'] !== $userId || $invoice['status'] !== 'paid') {
                jsonResponse(["error" => "Session de paiement déjà associée"], 409);
            }
            jsonResponse(["invoice" => $invoice, "existing" => true]);
        }
    }

    $numberCheck = $pdo->prepare("SELECT id FROM invoices WHERE invoice_number = ?");
    $numberCheck->execute([$invoiceNumber]);
    if ($numberCheck->fetch()) jsonResponse(["error" => "Numéro de facture déjà utilisé"], 409);

    $invoiceId = generateUuid();
    $metadataJson = json_encode($metadata, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($metadataJson === false) jsonResponse(["error" => "Métadonnées de facture invalides"], 400);
    $insert = $pdo->prepare("
        INSERT INTO invoices
            (id, user_id, invoice_number, description, amount_cents, status, source,
             customer_confirmed, validated_by_admin, license_id, metadata)
        VALUES (?, ?, ?, ?, ?, 'paid', 'mobile-scan', 1, 1, ?, ?)
    ");
    $insert->execute([
        $invoiceId,
        $userId,
        $invoiceNumber,
        $description,
        $amountCents,
        is_string($licenseId) && $licenseId !== '' ? $licenseId : null,
        $metadataJson,
    ]);
    $result = $pdo->prepare("SELECT * FROM invoices WHERE id = ?");
    $result->execute([$invoiceId]);
    jsonResponse(["invoice" => $result->fetch(), "existing" => false], 201);
}

if ($path === '/internal/invoices/mark-paid' && $method === 'POST') {
    $serviceKey = getenv('DDS_API_SERVICE_KEY');
    $headers = getallheaders();
    $authorization = $headers['Authorization'] ?? $headers['authorization'] ?? '';
    $providedKey = str_starts_with($authorization, 'Bearer ') ? substr($authorization, 7) : '';
    if (!$serviceKey || !$providedKey || !hash_equals($serviceKey, $providedKey)) {
        jsonResponse(["error" => "Non autorisé"], 401);
    }

    $invoiceId = getJsonInput()['invoice_id'] ?? '';
    if (!is_string($invoiceId) || $invoiceId === '') {
        jsonResponse(["error" => "Identifiant de facture manquant"], 400);
    }

    $pdo = getDbConnection();
    $stmt = $pdo->prepare("UPDATE invoices SET status = 'paid', updated_at = NOW() WHERE id = ?");
    $stmt->execute([$invoiceId]);
    if ($stmt->rowCount() === 0) {
        $check = $pdo->prepare("SELECT id, status FROM invoices WHERE id = ?");
        $check->execute([$invoiceId]);
        $invoice = $check->fetch();
        if (!$invoice) jsonResponse(["error" => "Facture introuvable"], 404);
        if ($invoice['status'] !== 'paid') jsonResponse(["error" => "Mise à jour impossible"], 500);
    }
    jsonResponse(["success" => true]);
}

// Manager-only user list used by the administration panel
if ($path === '/admin/users' && $method === 'GET') {
    $user = getAuthUser();
    if (!isManager($user)) jsonResponse(["error" => "Accès administrateur requis"], 403);

    $pdo = getDbConnection();
    $users = $pdo->query("
        SELECT u.id, u.email, u.role, u.created_at,
            (SELECT COUNT(*) FROM documents d WHERE d.user_id = u.id) AS document_count,
            (SELECT COALESCE(SUM(d.size_bytes), 0) FROM documents d WHERE d.user_id = u.id) AS storage_bytes,
            COALESCE(q.quota_limit_bytes, 2097152) AS quota_limit_bytes
        FROM users u
        LEFT JOIN user_quotas q ON q.user_id = u.id
        ORDER BY u.created_at DESC
    ")->fetchAll();
    foreach ($users as &$registeredUser) {
        $registeredUser['storage_mb'] = (int)ceil(((int)$registeredUser['storage_bytes']) / (1024 * 1024));
        $registeredUser['confirmed_at'] = $registeredUser['created_at'];
        $registeredUser['last_sign_in_at'] = null;
    }
    unset($registeredUser);

    $sessions = $pdo->query("
        SELECT user_id AS userId, email, role, connected_at AS connectedAt,
            last_seen, device, location
        FROM active_user_sessions
        WHERE last_seen >= NOW() - INTERVAL 45 SECOND
        ORDER BY last_seen DESC
    ")->fetchAll();
    foreach ($sessions as &$session) {
        $session['lastSeen'] = strtotime($session['last_seen']) * 1000;
        $session['location'] = is_string($session['location'])
            ? (json_decode($session['location'], true) ?: [])
            : ($session['location'] ?: []);
        unset($session['last_seen']);
    }
    unset($session);

    jsonResponse(["users" => $users, "activeSessions" => $sessions]);
}

// 7. USER QUOTAS
if ($path === '/user-quotas') {
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);

    $pdo = getDbConnection();
    $stmt = $pdo->prepare("SELECT * FROM user_quotas WHERE user_id = ?");
    $stmt->execute([$user['id']]);
    $quota = $stmt->fetch();

    if (!$quota) {
        // Create default
        $stmtI = $pdo->prepare("INSERT INTO user_quotas (user_id, quota_limit_bytes, used_bytes) VALUES (?, 2097152, 0)");
        $stmtI->execute([$user['id']]);
        $quota = ["user_id" => $user['id'], "quota_limit_bytes" => 2097152, "used_bytes" => 0];
    }
    jsonResponse($quota);
}

// 8. ADMIN BANNERS
$bannerStorageDir = __DIR__ . '/../storage/banners';
if (preg_match('#^/banners/image/([a-zA-Z0-9._-]+)$#', $path, $matches) && $method === 'GET') {
    $imagePath = $bannerStorageDir . '/' . basename($matches[1]);
    if (!is_file($imagePath)) jsonResponse(["error" => "Image introuvable"], 404);
    $mime = mime_content_type($imagePath) ?: 'application/octet-stream';
    header("Content-Type: $mime");
    header("Content-Length: " . filesize($imagePath));
    header("Cache-Control: public, max-age=86400");
    readfile($imagePath);
    exit;
}

if ($path === '/admin/banners') {
    $user = getAuthUser();
    if (!isManager($user)) jsonResponse(["error" => "Accès administrateur requis"], 403);
    $pdo = getDbConnection();

    if ($method === 'GET') {
        $stmt = $pdo->query("SELECT id, title, alt_text, image_url, storage_path, is_active, sort_order, created_at FROM homepage_banners ORDER BY sort_order ASC, created_at ASC");
        jsonResponse(["banners" => $stmt->fetchAll()]);
    }

    if ($method === 'POST') {
        $isMultipart = !empty($_FILES['image']);
        $input = $isMultipart ? $_POST : getJsonInput();
        $action = $input['action'] ?? 'create';
        $id = trim((string)($input['id'] ?? ''));
        $title = trim((string)($input['title'] ?? ''));
        $altText = trim((string)($input['alt_text'] ?? ''));
        $changes = [];
        $newStoragePath = null;
        $oldStoragePath = null;

        if ($action === 'update' && !$id) jsonResponse(["error" => "Identifiant manquant"], 400);
        if ($isMultipart) {
            $file = $_FILES['image'];
            if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || $file['size'] <= 0 || $file['size'] > 10485760) {
                jsonResponse(["error" => "L’image doit peser entre 1 octet et 10 Mo."], 413);
            }
            if ($title === '') jsonResponse(["error" => "Titre obligatoire"], 400);
            $mime = (new finfo(FILEINFO_MIME_TYPE))->file($file['tmp_name']);
            $extensions = [
                'image/avif' => 'avif',
                'image/gif' => 'gif',
                'image/jpeg' => 'jpg',
                'image/png' => 'png',
                'image/webp' => 'webp',
            ];
            if (!isset($extensions[$mime])) jsonResponse(["error" => "Format d’image non pris en charge"], 415);
            if (!is_dir($bannerStorageDir) && !mkdir($bannerStorageDir, 0750, true) && !is_dir($bannerStorageDir)) {
                jsonResponse(["error" => "Stockage des images indisponible"], 500);
            }
            $newStoragePath = generateUuid() . '.' . $extensions[$mime];
            if (!move_uploaded_file($file['tmp_name'], $bannerStorageDir . '/' . $newStoragePath)) {
                jsonResponse(["error" => "Impossible d’enregistrer l’image"], 500);
            }
            $changes['title'] = $title;
            $changes['alt_text'] = $altText ?: $title;
            $changes['image_url'] = 'https://dds.digitds.cloud/api/banners/image/' . $newStoragePath;
            $changes['storage_path'] = $newStoragePath;
        } else {
            if (isset($input['title']) && trim((string)$input['title']) !== '') $changes['title'] = trim((string)$input['title']);
            if (isset($input['alt_text'])) $changes['alt_text'] = trim((string)$input['alt_text']);
            if (isset($input['is_active'])) $changes['is_active'] = (int)(bool)$input['is_active'];
            if (isset($input['sort_order']) && is_numeric($input['sort_order'])) $changes['sort_order'] = (int)$input['sort_order'];
        }

        if ($action === 'update') {
            $find = $pdo->prepare("SELECT storage_path FROM homepage_banners WHERE id = ?");
            $find->execute([$id]);
            $current = $find->fetch();
            if (!$current) {
                if ($newStoragePath) @unlink($bannerStorageDir . '/' . $newStoragePath);
                jsonResponse(["error" => "Bannière introuvable"], 404);
            }
            $oldStoragePath = $current['storage_path'];
            if (!$changes) jsonResponse(["error" => "Aucune modification fournie"], 400);
            $set = [];
            $values = [];
            foreach ($changes as $column => $value) {
                $set[] = "`$column` = ?";
                $values[] = $value;
            }
            $set[] = "updated_at = NOW()";
            $values[] = $id;
            $stmt = $pdo->prepare("UPDATE homepage_banners SET " . implode(', ', $set) . " WHERE id = ?");
            $stmt->execute($values);
        } else {
            if (!$isMultipart || $title === '') jsonResponse(["error" => "Une image et un titre sont obligatoires"], 400);
            $lastOrder = (int)$pdo->query("SELECT COALESCE(MAX(sort_order), -1) FROM homepage_banners")->fetchColumn();
            $id = generateUuid();
            $stmt = $pdo->prepare("INSERT INTO homepage_banners (id, title, alt_text, image_url, storage_path, sort_order) VALUES (?, ?, ?, ?, ?, ?)");
            $stmt->execute([$id, $changes['title'], $changes['alt_text'], $changes['image_url'], $changes['storage_path'], $lastOrder + 1]);
        }

        if ($oldStoragePath && $newStoragePath) @unlink($bannerStorageDir . '/' . basename($oldStoragePath));
        $result = $pdo->prepare("SELECT id, title, alt_text, image_url, storage_path, is_active, sort_order, created_at FROM homepage_banners WHERE id = ?");
        $result->execute([$id]);
        jsonResponse(["banner" => $result->fetch()], $action === 'update' ? 200 : 201);
    }

    if ($method === 'DELETE') {
        $input = getJsonInput();
        $id = trim((string)($input['id'] ?? ''));
        if ($id === '') jsonResponse(["error" => "Identifiant manquant"], 400);
        $find = $pdo->prepare("SELECT storage_path FROM homepage_banners WHERE id = ?");
        $find->execute([$id]);
        $banner = $find->fetch();
        if (!$banner) jsonResponse(["error" => "Bannière introuvable"], 404);
        $delete = $pdo->prepare("DELETE FROM homepage_banners WHERE id = ?");
        $delete->execute([$id]);
        if ($banner['storage_path']) @unlink($bannerStorageDir . '/' . basename($banner['storage_path']));
        jsonResponse(["success" => true]);
    }
}

// 8. HOMEPAGE BANNERS
if ($path === '/homepage-banners' || $path === '/home-carousel-images') {
    $pdo = getDbConnection();
    if ($method === 'GET') {
        $stmt = $pdo->query("SELECT * FROM homepage_banners WHERE is_active = 1 ORDER BY sort_order ASC, created_at ASC");
        $banners = $stmt->fetchAll();
        jsonResponse(["images" => $banners, "data" => $banners]);
    }
    if ($method === 'POST') {
        $user = getAuthUser();
        if (!isManager($user)) jsonResponse(["error" => "Accès administrateur requis"], 403);
        $input = getJsonInput();
        $id = generateUuid();
        $title = $input['title'] ?? 'Bannière';
        $alt = $input['alt_text'] ?? '';
        $url = $input['image_url'] ?? '';
        $sort = (int)($input['sort_order'] ?? 0);
        $stmt = $pdo->prepare("INSERT INTO homepage_banners (id, title, alt_text, image_url, sort_order) VALUES (?, ?, ?, ?, ?)");
        $stmt->execute([$id, $title, $alt, $url, $sort]);
        jsonResponse(["success" => true, "id" => $id]);
    }
}

// 9. ACTIVE USER SESSIONS & HEARTBEAT
if ($path === '/session/heartbeat' || $path === '/active-sessions') {
    if ($method === 'POST') {
        $user = getAuthUser();
        if (!$user) jsonResponse(["error" => "Non autorisé"], 401);
        $input = getJsonInput();
        $userId = $user['id'];
        $email = $user['email'];
        $role = $user['role'];
        $device = $input['device'] ?? ($_SERVER['HTTP_USER_AGENT'] ?? 'Inconnu');
        $location = json_encode($input['location'] ?? [], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $connectedAt = $input['connectedAt'] ?? date('Y-m-d H:i:s');

        $pdo = getDbConnection();
        $stmt = $pdo->prepare("INSERT INTO active_user_sessions (user_id, email, role, connected_at, last_seen, device, location)
            VALUES (?, ?, ?, ?, NOW(), ?, ?)
            ON DUPLICATE KEY UPDATE email = VALUES(email), role = VALUES(role), last_seen = NOW(), device = VALUES(device), location = VALUES(location)");
        $stmt->execute([$userId, $email, $role, $connectedAt, $device, $location]);
        jsonResponse(["success" => true]);
    }
    if ($method === 'GET') {
        $user = getAuthUser();
        if (!isManager($user)) jsonResponse(["error" => "Accès administrateur requis"], 403);
        $pdo = getDbConnection();
        $stmt = $pdo->query("SELECT * FROM active_user_sessions WHERE last_seen >= NOW() - INTERVAL 15 MINUTE ORDER BY last_seen DESC");
        jsonResponse(["sessions" => $stmt->fetchAll()]);
    }
}

// 10. DOCUMENTS: LIST, UPLOAD, DELETE, DOWNLOAD
$storageDir = __DIR__ . '/../storage/documents';
if (!is_dir($storageDir)) {
    mkdir($storageDir, 0750, true);
}

if ($path === '/documents' && $method === 'GET') {
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);

    $pdo = getDbConnection();
    if ($user['role'] === 'manager') {
        $stmt = $pdo->query("SELECT * FROM documents ORDER BY created_at DESC");
    } else {
        $stmt = $pdo->prepare("SELECT * FROM documents WHERE user_id = ? ORDER BY created_at DESC");
        $stmt->execute([$user['id']]);
    }
    $docs = $stmt->fetchAll();
    foreach ($docs as &$doc) {
        $doc['download_url'] = "https://dds.digitds.cloud/api/documents/download/" . $doc['id'];
    }
    jsonResponse(["data" => $docs, "documents" => $docs]);
}

if ($path === '/documents/upload' && $method === 'POST') {
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);

    $name = "document_" . time() . ".pdf";
    $category = "Administratif";
    $content = null;

    if (!empty($_FILES['file'])) {
        $file = $_FILES['file'];
        $name = basename($_POST['fileName'] ?? $file['name']);
        $content = file_get_contents($file['tmp_name']);
        if (!empty($_POST['category'])) $category = $_POST['category'];
    } else {
        $input = getJsonInput();
        if (!empty($input['file']) || !empty($input['base64'])) {
            $raw = $input['file'] ?? $input['base64'];
            $raw = preg_replace('#^data:image/\w+;base64,#i', '', $raw);
            $raw = preg_replace('#^data:application/\w+;base64,#i', '', $raw);
            $content = base64_decode($raw);
            if (!empty($input['fileName'])) $name = $input['fileName'];
            if (!empty($input['category'])) $category = $input['category'];
        }
    }

    if ($content === null) {
        jsonResponse(["error" => "Fichier requis"], 400);
    }

    $sizeBytes = strlen($content);
    $pdo = getDbConnection();

    // Check Quota
    $stmtQ = $pdo->prepare("SELECT quota_limit_bytes, used_bytes FROM user_quotas WHERE user_id = ?");
    $stmtQ->execute([$user['id']]);
    $quota = $stmtQ->fetch();
    $limit = $quota ? (int)$quota['quota_limit_bytes'] : 2097152;
    $used = $quota ? (int)$quota['used_bytes'] : 0;

    if ($used + $sizeBytes > $limit) {
        jsonResponse(["error" => "Quota d'espace dépassé (limite: " . round($limit / 1048576, 2) . " Mo)"], 403);
    }

    $docId = generateUuid();
    $safeName = $docId . '_' . preg_replace('/[^a-zA-Z0-9_\.-]/', '_', $name);
    $destPath = $storageDir . '/' . $safeName;
    file_put_contents($destPath, $content);

    $mime = mime_content_type($destPath) ?: 'application/pdf';
    $expiresAt = date('Y-m-d H:i:s', time() + (48 * 3600));

    $stmtI = $pdo->prepare("INSERT INTO documents (id, user_id, name, path, category, size_bytes, mime_type, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    $stmtI->execute([$docId, $user['id'], $name, $safeName, $category, $sizeBytes, $mime, $expiresAt]);

    // Update quota
    $stmtU = $pdo->prepare("UPDATE user_quotas SET used_bytes = used_bytes + ?, updated_at = NOW() WHERE user_id = ?");
    $stmtU->execute([$sizeBytes, $user['id']]);

    jsonResponse([
        "success" => true,
        "document" => [
            "id" => $docId,
            "name" => $name,
            "category" => $category,
            "size_bytes" => $sizeBytes,
            "download_url" => "https://dds.digitds.cloud/api/documents/download/" . $docId
        ]
    ]);
}

if (preg_match('#^/documents/([a-zA-Z0-9_-]+)/replace$#', $path, $matches) && $method === 'POST') {
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);
    if (empty($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
        jsonResponse(["error" => "Fichier requis"], 400);
    }

    $pdo = getDbConnection();
    $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ?");
    $stmt->execute([$matches[1]]);
    $doc = $stmt->fetch();
    if (!$doc) jsonResponse(["error" => "Document introuvable"], 404);
    if ($user['role'] !== 'manager' && $doc['user_id'] !== $user['id']) {
        jsonResponse(["error" => "Accès refusé"], 403);
    }

    $file = $_FILES['file'];
    $size = (int)$file['size'];
    $oldSize = (int)$doc['size_bytes'];
    $delta = $size - $oldSize;
    $pdo->beginTransaction();
    try {
        $quota = $pdo->prepare("SELECT quota_limit_bytes, used_bytes FROM user_quotas WHERE user_id = ? FOR UPDATE");
        $quota->execute([$doc['user_id']]);
        $quotaRow = $quota->fetch();
        $limit = (int)($quotaRow['quota_limit_bytes'] ?? 2097152);
        $used = (int)($quotaRow['used_bytes'] ?? 0);
        if ($delta > 0 && $used + $delta > $limit) {
            $pdo->rollBack();
            jsonResponse(["error" => "Quota d'espace dépassé"], 403);
        }

        $name = basename($_POST['fileName'] ?? $file['name']);
        $safeName = $doc['user_id'] . '_' . generateUuid() . '_' . preg_replace('/[^a-zA-Z0-9_.-]/', '_', $name);
        if (!move_uploaded_file($file['tmp_name'], $storageDir . '/' . $safeName)) {
            $pdo->rollBack();
            jsonResponse(["error" => "Impossible d’enregistrer le fichier"], 500);
        }
        $mime = mime_content_type($storageDir . '/' . $safeName) ?: 'application/octet-stream';
        $update = $pdo->prepare("UPDATE documents SET name = ?, path = ?, size_bytes = ?, mime_type = ?, expires_at = ?, updated_at = NOW() WHERE id = ?");
        $update->execute([
            $name,
            $safeName,
            $size,
            $mime,
            date('Y-m-d H:i:s', time() + (48 * 3600)),
            $doc['id']
        ]);
        if ($quotaRow) {
            $quotaUpdate = $pdo->prepare("UPDATE user_quotas SET used_bytes = GREATEST(0, used_bytes + ?), updated_at = NOW() WHERE user_id = ?");
            $quotaUpdate->execute([$delta, $doc['user_id']]);
        }
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        if (isset($safeName) && is_file($storageDir . '/' . $safeName)) @unlink($storageDir . '/' . $safeName);
        jsonResponse(["error" => "Échec du remplacement du document"], 500);
    }

    $oldFilePath = resolveStoredDocumentPath($storageDir, $doc['path']);
    if ($oldFilePath && is_file($oldFilePath)) {
        @unlink($oldFilePath);
    }
    $result = $pdo->prepare("SELECT * FROM documents WHERE id = ?");
    $result->execute([$doc['id']]);
    $updatedDoc = $result->fetch();
    $updatedDoc['download_url'] = "https://dds.digitds.cloud/api/documents/download/" . $doc['id'];
    jsonResponse(["success" => true, "document" => $updatedDoc]);
}

// Download endpoint
if (preg_match('#^/documents/([a-zA-Z0-9_-]+)/signed-url$#', $path, $matches) && $method === 'GET') {
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);
    $pdo = getDbConnection();
    $stmt = $pdo->prepare("SELECT id, user_id FROM documents WHERE id = ?");
    $stmt->execute([$matches[1]]);
    $doc = $stmt->fetch();
    if (!$doc) jsonResponse(["error" => "Document introuvable"], 404);
    if ($user['role'] !== 'manager' && $doc['user_id'] !== $user['id']) {
        jsonResponse(["error" => "Accès refusé"], 403);
    }

    $expiresAt = time() + 900;
    $signature = createDownloadSignature($doc['id'], $expiresAt);
    $url = "https://dds.digitds.cloud/api/documents/download/" . rawurlencode($doc['id'])
        . "?expires=" . $expiresAt . "&signature=" . $signature;
    jsonResponse(["signed_url" => $url, "expires_at" => $expiresAt]);
}

if (preg_match('#^/documents/download/([a-zA-Z0-9_-]+)$#', $path, $matches)) {
    $docId = $matches[1];
    $user = getAuthUser();
    if (!$user) {
        $expiresAt = filter_var($_GET['expires'] ?? null, FILTER_VALIDATE_INT);
        $signature = $_GET['signature'] ?? '';
        if (!$expiresAt || $expiresAt < time() || $expiresAt > time() + 900 ||
            !is_string($signature) ||
            !hash_equals(createDownloadSignature($docId, $expiresAt), $signature)) {
            jsonResponse(["error" => "Lien de téléchargement expiré ou invalide"], 401);
        }
    }
    $pdo = getDbConnection();
    $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ?");
    $stmt->execute([$docId]);
    $doc = $stmt->fetch();
    if (!$doc) jsonResponse(["error" => "Document introuvable"], 404);
    if ($user && $user['role'] !== 'manager' && $doc['user_id'] !== $user['id']) {
        jsonResponse(["error" => "Accès refusé"], 403);
    }

    $filePath = resolveStoredDocumentPath($storageDir, $doc['path']);
    if (!$filePath || !is_file($filePath)) {
        jsonResponse(["error" => "Fichier physique introuvable"], 404);
    }

    $mime = mime_content_type($filePath) ?: 'application/octet-stream';
    $downloadName = preg_replace('/[\r\n"\\\\]/', '_', basename((string)$doc['name']));
    header("X-Content-Type-Options: nosniff");
    header("Cache-Control: private, no-store");
    header("Content-Type: $mime");
    header("Content-Length: " . filesize($filePath));
    header("Content-Disposition: attachment; filename=\"" . $downloadName . "\"");
    readfile($filePath);
    exit;
}

// Single document route
if (preg_match('#^/documents/([a-zA-Z0-9_-]+)$#', $path, $matches)) {
    $docId = $matches[1];
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);

    $pdo = getDbConnection();
    $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ?");
    $stmt->execute([$docId]);
    $doc = $stmt->fetch();
    if (!$doc) jsonResponse(["error" => "Document introuvable"], 404);

    if ($user['role'] !== 'manager' && $doc['user_id'] !== $user['id']) {
        jsonResponse(["error" => "Accès refusé"], 403);
    }

    if ($method === 'GET') {
        $doc['download_url'] = "https://dds.digitds.cloud/api/documents/download/" . $doc['id'];
        jsonResponse(["document" => $doc, "data" => $doc]);
    }

    if ($method === 'DELETE') {
        $filePath = resolveStoredDocumentPath($storageDir, $doc['path']);
        if ($filePath && is_file($filePath)) @unlink($filePath);

        $stmtD = $pdo->prepare("DELETE FROM documents WHERE id = ?");
        $stmtD->execute([$docId]);

        // Decrement quota
        $stmtQ = $pdo->prepare("UPDATE user_quotas SET used_bytes = GREATEST(0, used_bytes - ?), updated_at = NOW() WHERE user_id = ?");
        $stmtQ->execute([(int)$doc['size_bytes'], $doc['user_id']]);

        jsonResponse(["success" => true, "message" => "Document supprimé"]);
    }
}

// 11. INVOICES & LICENSES
if ($path === '/invoices') {
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);
    $pdo = getDbConnection();

    if ($method === 'GET') {
        if ($user['role'] === 'manager') {
            $stmt = $pdo->query("SELECT * FROM invoices ORDER BY created_at DESC");
        } else {
            $stmt = $pdo->prepare("SELECT * FROM invoices WHERE user_id = ? ORDER BY created_at DESC");
            $stmt->execute([$user['id']]);
        }
        jsonResponse(["invoices" => $stmt->fetchAll(), "data" => $stmt->fetchAll()]);
    }

    if ($method === 'POST') {
        if (!isManager($user)) jsonResponse(["error" => "Accès administrateur requis"], 403);
        $input = getJsonInput();
        $id = generateUuid();
        $invNum = $input['invoice_number'] ?? ('FAC-' . date('Ymd') . '-' . mt_rand(100, 999));
        $desc = $input['description'] ?? 'Abonnement DDS';
        $amount = (int)($input['amount_cents'] ?? 0);
        $stmt = $pdo->prepare("INSERT INTO invoices (id, user_id, invoice_number, description, amount_cents, status) VALUES (?, ?, ?, ?, ?, 'paid')");
        $stmt->execute([$id, $user['id'], $invNum, $desc, $amount]);
        jsonResponse(["success" => true, "invoice_id" => $id]);
    }
}

if ($path === '/user-licenses') {
    $user = getAuthUser();
    if (!$user) jsonResponse(["error" => "Non autorisé"], 401);
    $pdo = getDbConnection();

    if ($method === 'GET') {
        $stmt = $pdo->prepare("SELECT * FROM user_licenses WHERE user_id = ? AND status = 'active' AND valid_until > NOW() ORDER BY valid_until DESC LIMIT 1");
        $stmt->execute([$user['id']]);
        $license = $stmt->fetch();
        jsonResponse(["license" => $license, "data" => $license]);
    }
}

// 12. GENERIC QUERY ENDPOINT (DDS SQL bridge)
if ($path === '/query' && $method === 'POST') {
    $input = getJsonInput();
    $table = preg_replace('/[^a-zA-Z0-9_]/', '', $input['table'] ?? '');
    $action = strtolower($input['action'] ?? 'select');
    $user = getAuthUser();

    $allowedTables = [
        'users', 'user_quotas', 'documents', 'user_licenses', 'invoices',
        'quote_requests', 'order_requests', 'homepage_banners', 'active_user_sessions',
        'ocr_processed_documents'
    ];

    if (!in_array($table, $allowedTables)) {
        jsonResponse(["error" => "Table non autorisée"], 400);
    }

    if (!$user && $table !== 'homepage_banners') {
        jsonResponse(["error" => "Authentification requise"], 401);
    }
    if ($table === 'users' && !isManager($user)) {
        jsonResponse(["error" => "Accès administrateur requis"], 403);
    }
    if (
        $user &&
        !isManager($user) &&
        in_array($table, ['user_quotas', 'user_licenses', 'invoices'], true) &&
        $action !== 'select'
    ) {
        jsonResponse(["error" => "Cette opération doit être effectuée par un service autorisé"], 403);
    }
    if (in_array($table, ['active_user_sessions', 'homepage_banners']) && $action !== 'select' && !isManager($user)) {
        jsonResponse(["error" => "Accès administrateur requis"], 403);
    }

    $pdo = getDbConnection();

    if ($action === 'select') {
        $sql = "SELECT * FROM `$table` WHERE 1=1";
        $params = [];

        // Apply filters
        if (!empty($input['filters']) && is_array($input['filters'])) {
            foreach ($input['filters'] as $filter) {
                $col = preg_replace('/[^a-zA-Z0-9_]/', '', $filter['column'] ?? '');
                $op = $filter['operator'] ?? '=';
                $val = $filter['value'] ?? null;
                if (!in_array($op, ['=', '!=', '>', '<', '>=', '<=', 'LIKE', 'IN'])) $op = '=';
                $sql .= " AND `$col` $op ?";
                $params[] = $val;
            }
        }

        // If not manager and table has user_id, restrict
        if ($user && !isManager($user) && in_array($table, ['documents', 'invoices', 'user_quotas', 'user_licenses', 'quote_requests', 'order_requests', 'ocr_processed_documents'])) {
            $sql .= " AND `user_id` = ?";
            $params[] = $user['id'];
        }
        if ($table === 'active_user_sessions' && !isManager($user)) {
            $sql .= " AND `user_id` = ?";
            $params[] = $user['id'];
        }

        if (!empty($input['order'])) {
            $orderCol = preg_replace('/[^a-zA-Z0-9_]/', '', $input['order']['column'] ?? 'created_at');
            $orderDir = strtoupper($input['order']['direction'] ?? 'DESC') === 'ASC' ? 'ASC' : 'DESC';
            $sql .= " ORDER BY `$orderCol` $orderDir";
        }

        if (!empty($input['limit'])) {
            $sql .= " LIMIT " . (int)$input['limit'];
        }

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        if ($input['single'] ?? false) {
            jsonResponse(["data" => $rows[0] ?? null, "error" => null, "count" => count($rows)]);
        }
        jsonResponse(["data" => $rows, "error" => null, "count" => count($rows)]);
    }

    if ($action === 'insert') {
        if (!$user) jsonResponse(["error" => "Authentification requise"], 401);
        if ($table === 'users') jsonResponse(["error" => "Utilisez le point d’accès d’inscription"], 400);
        if ($table === 'documents' && !isManager($user)) {
            jsonResponse(["error" => "Utilisez le point d’accès sécurisé des documents"], 403);
        }
        $data = $input['data'] ?? [];
        if (!isset($data['id'])) $data['id'] = generateUuid();
        if (isset($data['user_id']) && $user['role'] !== 'manager') {
            $data['user_id'] = $user['id'];
        }
        if (in_array($table, ['documents', 'invoices', 'user_quotas', 'user_licenses', 'quote_requests', 'order_requests', 'ocr_processed_documents'])) {
            $data['user_id'] = $user['role'] === 'manager' && isset($data['user_id']) ? $data['user_id'] : $user['id'];
        }

        $cols = array_keys($data);
        $escapedCols = array_map(fn($c) => "`" . preg_replace('/[^a-zA-Z0-9_]/', '', $c) . "`", $cols);
        $placeholders = array_fill(0, count($cols), '?');

        $sql = "INSERT INTO `$table` (" . implode(', ', $escapedCols) . ") VALUES (" . implode(', ', $placeholders) . ")";
        $stmt = $pdo->prepare($sql);
        $stmt->execute(array_map('normalizeDbValue', array_values($data)));

        jsonResponse(["data" => $data, "error" => null]);
    }

    if ($action === 'update') {
        if (!$user) jsonResponse(["error" => "Authentification requise"], 401);
        if (empty($input['filters']) || !is_array($input['filters'])) {
            jsonResponse(["error" => "Un filtre est obligatoire pour modifier des données"], 400);
        }
        $data = $input['data'] ?? [];
        if (!is_array($data) || !$data) jsonResponse(["error" => "Aucune donnée à modifier"], 400);
        if ($table === 'users' && !isManager($user)) jsonResponse(["error" => "Accès administrateur requis"], 403);
        if ($table === 'documents' && !isManager($user)) {
            foreach (array_keys($data) as $column) {
                if (!in_array($column, ['name', 'category'], true)) {
                    jsonResponse(["error" => "Champ document non modifiable"], 403);
                }
            }
        }

        $set = [];
        $params = [];
        foreach ($data as $column => $value) {
            $safeColumn = preg_replace('/[^a-zA-Z0-9_]/', '', (string)$column);
            if ($safeColumn === 'id' || $safeColumn === 'user_id') continue;
            $set[] = "`$safeColumn` = ?";
            $params[] = normalizeDbValue($value);
        }
        if (!$set) jsonResponse(["error" => "Aucune colonne modifiable"], 400);

        $where = [];
        foreach ($input['filters'] as $filter) {
            $col = preg_replace('/[^a-zA-Z0-9_]/', '', $filter['column'] ?? '');
            $where[] = "`$col` = ?";
            $params[] = $filter['value'] ?? null;
        }
        if (!isManager($user) && in_array($table, ['documents', 'invoices', 'user_quotas', 'user_licenses', 'quote_requests', 'order_requests', 'ocr_processed_documents'])) {
            $where[] = "`user_id` = ?";
            $params[] = $user['id'];
        }

        $stmt = $pdo->prepare("UPDATE `$table` SET " . implode(', ', $set) . " WHERE " . implode(' AND ', $where));
        $stmt->execute($params);
        jsonResponse(["success" => true, "data" => [], "error" => null]);
    }

    if ($action === 'delete') {
        if (!$user) jsonResponse(["error" => "Authentification requise"], 401);
        if ($table === 'documents' && !isManager($user)) {
            jsonResponse(["error" => "Utilisez le point d’accès sécurisé des documents"], 403);
        }
        $sql = "DELETE FROM `$table` WHERE 1=1";
        $params = [];

        if (!empty($input['filters'])) {
            foreach ($input['filters'] as $filter) {
                $col = preg_replace('/[^a-zA-Z0-9_]/', '', $filter['column'] ?? '');
                $sql .= " AND `$col` = ?";
                $params[] = $filter['value'];
            }
        }
        if (!isManager($user) && in_array($table, ['documents', 'invoices', 'user_licenses', 'quote_requests', 'order_requests', 'ocr_processed_documents'])) {
            $sql .= " AND `user_id` = ?";
            $params[] = $user['id'];
        }

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        jsonResponse(["success" => true, "error" => null]);
    }
}

// 13. FALLBACK / 404
jsonResponse([
    "error" => "Endpoint not found",
    "path" => $path,
    "method" => $method
], 404);
