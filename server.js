import 'dotenv/config';
import express from 'express';
import sqlRoutes from './routes/sqlRoutes.js';

const app  = express();
const PORT = process.env.PORT ?? 3000;

app.use(express.json());
app.disable('x-powered-by');
app.use('/api', sqlRoutes);

app.listen(PORT, () => {
  console.log(`\n  AI SQL API running on http://localhost:${PORT}`);
  console.log(`  POST /api/generate-sql`);
  console.log(`  GET  /api/health\n`);
});

export default app; 