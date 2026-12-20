import { config } from '../server/src/config/env.js';
import { createApp } from '../server/src/app.js';

const app = createApp({ appConfig: config });

export default app;
