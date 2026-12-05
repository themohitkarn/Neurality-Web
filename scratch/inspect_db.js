const { Client } = require("pg");

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required to inspect the database.");
  }

  const client = new Client({
    connectionString
  });
  await client.connect();
  console.log("Connected to PostgreSQL successfully!");
  
  const res = await client.query(`
    SELECT column_name, data_type 
    FROM information_schema.columns 
    WHERE table_name = 'cached_conversation_snapshots'
  `);
  console.log("Columns of 'cached_conversation_snapshots':");
  console.log(res.rows);
  
  await client.end();
}

main().catch(err => {
  console.error("Database inspection failed.");
  process.exitCode = 1;
});
