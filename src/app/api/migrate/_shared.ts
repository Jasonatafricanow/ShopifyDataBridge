import { NextRequest, NextResponse } from 'next/server';
import {
  CsvValidationError,
  resolveMigrationProgress,
  validateCsvFile,
  type ImportOptions,
  type ImportResult,
} from '@/services/migration/csv-importer';
import { isValidMigrationId } from '@/lib/security';
import { errorResponse, requireUser } from '@/services/auth/auth-middleware';

export function createMigrateRouteHandler(
  importer: (file: File, options?: ImportOptions) => Promise<ImportResult>,
) {
  async function POST(request: NextRequest) {
    try {
      await requireUser(request);
      const formData = await request.formData();
      const file = validateCsvFile(formData.get('file'));
      const rawSessionId =
        formData.get('migration_id')
        ?? formData.get('session_id')
        ?? request.nextUrl.searchParams.get('session_id');
      let sessionId: string | undefined;
      if (typeof rawSessionId === 'string' && rawSessionId.trim() !== '') {
        const trimmed = rawSessionId.trim();
        if (!isValidMigrationId(trimmed)) {
          return NextResponse.json({ error: '无效的迁移ID' }, { status: 400 });
        }
        sessionId = trimmed;
      }
      return NextResponse.json(await importer(file, { sessionId }));
    } catch (err) {
      if (err instanceof CsvValidationError) {
        return NextResponse.json({ error: err.message }, { status: err.statusCode });
      }
      return errorResponse(err);
    }
  }

  async function GET(request: NextRequest) {
    try {
      await requireUser(request);
      const id = request.nextUrl.searchParams.get('id');
      if (!id) return NextResponse.json({ error: '缺少迁移ID' }, { status: 400 });
      if (!isValidMigrationId(id)) {
        return NextResponse.json({ error: '无效的迁移ID' }, { status: 400 });
      }
      const progress = await resolveMigrationProgress(id);
      if (!progress) return NextResponse.json({ error: '未找到迁移进度' }, { status: 404 });
      return NextResponse.json(progress);
    } catch (err) {
      return errorResponse(err);
    }
  }

  return { POST, GET };
}
