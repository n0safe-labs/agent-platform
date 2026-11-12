import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { PlatformEventsService } from '@/core/events/platform-events.service';

/** Any successful change to users, tokens or access requests tells open dashboards to refresh their lists. */
@Injectable()
export class AccessChangedInterceptor implements NestInterceptor {
    constructor(private readonly events: PlatformEventsService) {}

    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        const method = context.switchToHttp().getRequest<Request>().method;
        return next.handle().pipe(
            tap(() => {
                if (method !== 'GET') this.events.emit('access');
            }),
        );
    }
}
