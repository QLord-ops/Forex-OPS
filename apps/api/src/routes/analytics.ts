import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { periodOf } from '../services/analytics-period.js';
import { buildTableWorkbook, sendWorkbook } from '../services/analytics-export.js';
import { distanceReport } from '../services/daily-distance.js';
import { requireDispatcherRoles } from '../services/dispatcher-auth.js';
import { trailerReport } from '../services/trailer-analytics.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД.');
const periodQuery = z.object({ from: day.optional(), to: day.optional() });
const BERLIN_DATE = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' });
const dateOf = (iso: string) => BERLIN_DATE.format(new Date(iso));
const dayLabel = (key: string) => `${key.slice(8, 10)}.${key.slice(5, 7)}.${key.slice(0, 4)}`;

const periodFrom = (request: FastifyRequest) => periodOf(periodQuery.parse(request.query));

/** The boss's figures (owner, 30.11.2026): read-only for every dispatcher, the whole fleet. */
export function registerAnalyticsRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const anyone = { preHandler: requireDispatcherRoles('admin', 'dispatcher') };

  app.get('/analytics/distance', anyone, async (request) => distanceReport(prisma, periodFrom(request)));

  app.get('/analytics/distance.xlsx', anyone, async (request, reply) => {
    const period = periodFrom(request);
    const report = await distanceReport(prisma, period);
    const cell = (value: { km: number; source: string } | null | undefined) => value ? value.km : null;
    const buffer = await buildTableWorkbook([{
      sheet: 'Пробег', title: `Пробег по дням, км · ${dayLabel(period.from)} – ${dayLabel(period.to)}`,
      notes: ['Км за день по Берлину: по одометру Webfleet; где одометра нет — по поездкам Webfleet. Пусто — данных нет.'],
      headers: ['Машина', 'Номер', ...report.days.map((key) => dayLabel(key).slice(0, 5)), 'Итого', 'Дней в пути', 'Ø за день в пути'],
      widths: [10, 13, ...report.days.map(() => 8), 10, 12, 15],
      rows: [
        ...report.vehicles.map((row) => [row.vehicleNumber, row.licensePlate ?? '', ...report.days.map((key) => cell(row.days[key])), row.totalKm, row.drivingDays, row.averageKm]),
        ['Весь парк', '', ...report.days.map((key) => report.totals.byDay[key] ?? 0), report.totals.km, null, null]
      ]
    }]);
    return sendWorkbook(reply, `Пробег ${period.from} – ${period.to}.xlsx`, buffer);
  });

  app.get('/analytics/trailers', anyone, async (request) => trailerReport(prisma, periodFrom(request)));

  app.get('/analytics/trailers.xlsx', anyone, async (request, reply) => {
    const period = periodFrom(request);
    const report = await trailerReport(prisma, period);
    const buffer = await buildTableWorkbook([
      {
        sheet: 'Трейлеры', title: `Трейлеры GÖ-FX ${dayLabel(period.from)} – ${dayLabel(period.to)}`,
        notes: [`Туров без прицепа: ${report.other.withoutTrailer}, с другим прицепом: ${report.other.otherTrailer}`],
        headers: ['Трейлер', 'Туров', 'Дней в работе', 'Машины (туров)', 'Первый тур', 'Последний тур', 'Сейчас на машине', 'Auftrag'],
        widths: [14, 9, 15, 28, 13, 13, 14, 40],
        rows: report.trailers.map((item) => [
          item.trailer, item.tours, item.days, item.vehicles.map((vehicle) => `${vehicle.vehicleNumber} (${vehicle.tours})`).join(', '),
          dateOf(item.firstAt), dateOf(item.lastAt), item.currentVehicle?.vehicleNumber ?? '', item.orders.join(', ')
        ])
      },
      {
        sheet: 'Не ездили', title: 'Трейлеры GÖ-FX без туров за период',
        headers: ['Трейлер', 'Последний тур', 'Последняя машина'], widths: [14, 15, 17],
        rows: report.idle.map((item) => [item.trailer, dateOf(item.lastAt), item.lastVehicleNumber])
      }
    ]);
    return sendWorkbook(reply, `Трейлеры ${period.from} – ${period.to}.xlsx`, buffer);
  });
}
