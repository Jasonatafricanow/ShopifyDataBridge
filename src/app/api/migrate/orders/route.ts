import { importOrders } from '@/services/migration/order-importer';
import { createMigrateRouteHandler } from '../_shared';

const handler = createMigrateRouteHandler(importOrders);
export const POST = handler.POST;
export const GET = handler.GET;
