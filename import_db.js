const fs = require('fs');
const mysql = require('mysql2/promise');
const path = require('path');
require('dotenv').config();

async function importDatabase() {
    console.log("Connecting to Railway Database...");
    try {
        const connection = await mysql.createConnection({
            host: process.env.DB_HOST,
            port: process.env.DB_PORT,
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD || process.env.DB_PASS,
            database: process.env.DB_NAME,
            multipleStatements: true // Crucial for running a full schema.sql file
        });

        console.log("Connected successfully! Reading schema.sql...");
        
        const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
        
        console.log("Importing tables... (This might take a moment)");
        await connection.query(sql);
        
        console.log("✅ Database imported successfully to Railway!");
        await connection.end();
        process.exit(0);
    } catch (err) {
        console.error("❌ Error importing database:", err);
        process.exit(1);
    }
}

importDatabase();
