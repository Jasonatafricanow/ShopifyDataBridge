import { importCustomers } from '@/services/migration/customer-importer';
import { createMigrateRouteHandler } from '../_shared';

const handler = createMigrateRouteHandler(importCustomers);
export const POST = handler.POST;
export const GET = handler.GET;
