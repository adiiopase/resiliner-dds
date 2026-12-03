<?php
// Database configuration for DigitalDocs Solutions
define('DB_HOST', getenv('DDS_DB_HOST') ?: 'localhost');
define('DB_NAME', getenv('DDS_DB_NAME') ?: 'dds_db');
define('DB_USER', (string) getenv('DDS_DB_USER'));
define('DB_PASS', (string) getenv('DDS_DB_PASSWORD'));
define('ADMIN_EMAIL', 'adiiopase@gmail.com');
define('ADMIN_PIN', trim((string) getenv('ADMIN_PIN')));
define('JWT_SECRET', (string) getenv('DDS_JWT_SECRET'));

function getDbConnection() {
    static $pdo = null;
    if ($pdo === null) {
        $dsn = "mysql:host=" . DB_HOST . ";dbname=" . DB_NAME . ";charset=utf8mb4";
        $options = [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ];
        try {
            $pdo = new PDO($dsn, DB_USER, DB_PASS, $options);
        } catch (PDOException $e) {
            error_log('Database connection error: ' . $e->getMessage());
            http_response_code(500);
            echo json_encode(["error" => "Database connection error"]);
            exit;
        }
    }
    return $pdo;
}
