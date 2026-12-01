SELECT 'CREATE DATABASE sameboat_test OWNER mattomar'
WHERE NOT EXISTS (
    SELECT FROM pg_database
    WHERE datname = 'sameboat_test'
)\gexec