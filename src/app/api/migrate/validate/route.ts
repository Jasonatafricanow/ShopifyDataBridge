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
    const rawMigrationIds =
      body && typeof body === "object" && "migration_ids" in body
        ? (body as { migration_ids?: unknown }).migration_ids
        : undefined;

    const extraIds: string[] = [];
    if (rawMigrationIds !== undefined) {
      if (!Array.isArray(rawMigrationIds)) {
        return NextResponse.json(
          { error: "migration_ids must be an array" },
          { status: 400 },
        );
      }
      for (const candidate of rawMigrationIds) {
        if (!isValidMigrationId(candidate)) {
          return NextResponse.json(
            { error: "Invalid migration_id in migration_ids" },
            { status: 400 },
          );
        }
        extraIds.push(candidate);
      }
    }

    if (!migrationId && extraIds.length === 0) {
      return NextResponse.json(
        { error: "migration_id is required" },
        { status: 400 },
      );
    }
    if (migrationId !== undefined && !isValidMigrationId(migrationId)) {
      return NextResponse.json(
        { error: "Invalid migration_id" },
        { status: 400 },
      );
    }

    const result = await validateMigration(
      typeof migrationId === "string" ? migrationId : undefined,
      extraIds,
    );
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
