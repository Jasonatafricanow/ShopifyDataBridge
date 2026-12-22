import { NextRequest, NextResponse } from 'next/server';
import { validateMigration } from '@/services/migration/validator';
import { isValidMigrationId } from '@/lib/security';
import { requireUser, errorResponse } from '@/services/auth/auth-middleware';

// POST /api/migrate/validate — 验证迁移数据完整性
export async function POST(request: NextRequest) {
  try {
    await requireUser(request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body" },
        { status: 400 },
      );
    }

    const migrationId =
      body && typeof body === "object" && "migration_id" in body
        ? (body as { migration_id?: unknown }).migration_id
        : undefined;
    if (!migrationId) {
      return NextResponse.json(
        { error: "migration_id is required" },
        { status: 400 },
      );
    }
    if (!isValidMigrationId(migrationId)) {
      return NextResponse.json(
        { error: "Invalid migration_id" },
        { status: 400 },
      );
    }

    const result = await validateMigration(migrationId);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
