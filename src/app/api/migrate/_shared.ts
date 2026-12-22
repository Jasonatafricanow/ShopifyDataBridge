import { NextRequest, NextResponse } from 'next/server';
import { getProgress, type ImportResult } from '@/services/migration/csv-importer';
import { errorResponse, requireUser } from '@/services/auth/auth-middleware';

export function createMigrateRouteHandler(
  importer: (file: File) => Promise<ImportResult>,
) {
  async function POST(request: NextRequest) {
    try {
      await requireUser(request);
      const formData = await request.formData();
      const file = formData.get('file') as File | null;
      if (!file) {
        return NextResponse.json({ error: '请上传CSV文件' }, { status: 400 });
      }
      return NextResponse.json(await importer(file));
    } catch (err) {
      return errorResponse(err);
    }
  }

  async function GET(request: NextRequest) {
    try {
      await requireUser(request);
      const id = request.nextUrl.searchParams.get('id');
      if (!id) return NextResponse.json({ error: '缺少迁移ID' }, { status: 400 });
      const progress = getProgress(id);
      if (!progress) return NextResponse.json({ error: '未找到迁移进度' }, { status: 404 });
      return NextResponse.json(progress);
    } catch (err) {
      return errorResponse(err);
    }
  }

  return { POST, GET };
}
