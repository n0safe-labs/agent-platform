import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadEnv } from './config/env/env';
import { allowedWebOrigins } from './config/env/web-origins';

async function bootstrap() {
    const env = loadEnv();
    // bodyParser is disabled because oRPC owns request parsing; the GitHub
    // webhook controller reads the raw body itself for signature verification.
    const app = await NestFactory.create(AppModule, { bodyParser: false });
    // Only the configured dashboard may call the API from a browser (never reflect arbitrary origins).
    const origins = allowedWebOrigins({ webUrl: env.WEB_URL, corsOrigins: env.API_CORS_ORIGINS, localWebPort: env.LOCAL_WEB_PORT });
    app.enableCors({ origin: origins, credentials: true });
    // Without this SIGTERM kills the process before onModuleDestroy runs: scheduler timers and worker containers are left behind.
    app.enableShutdownHooks();

    await app.listen(env.API_PORT);
    console.log(`🚀 Agent Platform API listening on http://localhost:${env.API_PORT}`);
}

bootstrap().catch((error) => {
    console.error('Failed to start the application:', error);
    process.exit(1);
});
