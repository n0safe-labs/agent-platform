import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadEnv } from './config/env/env';

async function bootstrap() {
    const env = loadEnv();
    // bodyParser is disabled because oRPC owns request parsing; the GitHub
    // webhook controller reads the raw body itself for signature verification.
    const app = await NestFactory.create(AppModule, { bodyParser: false });
    // Only the configured dashboard may call the API from a browser (never reflect arbitrary origins).
    const origins = [env.WEB_URL, ...env.API_CORS_ORIGINS.split(',').map((value) => value.trim())]
        .filter(Boolean)
        .map((value) => value.replace(/\/+$/, ''));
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
