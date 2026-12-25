import express from 'express';
import cors from 'cors';
import healthRoutes from './routes/health.routes.js';

const app = express();

app.use(cors());
app.use(express.json());

app.use('/api/health', healthRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: 'Not Found' });
});

export default app;
