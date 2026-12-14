import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { AuditActor } from '../services/audit-log.js';
import { requireDispatcherRoles } from '../services/dispatcher-auth.js';
import { TicketError, ticketReportInput, type TicketService } from '../services/tickets.js';

function actorOf(request: FastifyRequest): AuditActor | undefined {
  const session = request.dispatcherSession;
  return session ? { role: session.role, sessionId: session.sessionId, dispatcherId: session.dispatcherId } : undefined;
}

/** Tickets are the whole desk's: every dispatcher sees them, reports a problem and closes one that is done. */
export function registerTicketRoutes(app: FastifyInstance, tickets: TicketService) {
  const roles = requireDispatcherRoles('admin', 'dispatcher');

  app.get('/tickets', { preHandler: roles }, async () => tickets.list());

  app.post('/tickets', { preHandler: roles, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    return reply.status(201).send(await tickets.report(ticketReportInput.parse(request.body), actorOf(request)));
  });

  app.post('/tickets/:id/resolve', { preHandler: roles, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { id } = z.object({ id: z.string().trim().min(1).max(64) }).parse(request.params);
    try { return await tickets.resolve(id, actorOf(request)); }
    catch (error) {
      if (error instanceof TicketError) return reply.status(error.statusCode).send({ error: error.message });
      throw error;
    }
  });
}
