import { importProducts } from '@/services/migration/product-importer';
import { createMigrateRouteHandler } from '../_shared';

const handler = createMigrateRouteHandler(importProducts);
export const POST = handler.POST;
export const GET = handler.GET;
