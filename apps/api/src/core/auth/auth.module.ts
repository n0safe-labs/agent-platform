import { Global, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthManagementController } from './auth-management.controller';
import { AuthMiddleware } from './auth.middleware';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';

/**
 * Auth (CORE, global): sign in with GitHub, cookie sessions, API tokens, roles.
 * Private by default: the global guard protects every route not marked @Public().
 */
@Global()
@Module({
    controllers: [AuthController, AuthManagementController],
    providers: [AuthRepository, AuthService, AuthMiddleware, { provide: APP_GUARD, useClass: AuthGuard }],
    exports: [AuthService],
})
export class AuthModule implements NestModule {
    configure(consumer: MiddlewareConsumer): void {
        consumer.apply(AuthMiddleware).forRoutes('*');
    }
}
