import { Router }              from 'express';
import { validate }            from '../middleware/validate.js';
import { generateSQLHandler }  from '../controllers/sqlController.js';

const router = Router();

router.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

router.post('/generate-sql', validate, generateSQLHandler);

export default router;