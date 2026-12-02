import 'dotenv/config';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 5000;

createApp().listen(PORT, () => {
  console.log(`Backend listening on http://localhost:${PORT}`);
});
