import { NextRequest, NextResponse } from "next/server";
import { resolveMigrationProgress } from "@/services/migration/csv-importer";
import { isValidMigrationId } from "@/lib/security";
import { requireUser, errorResponse } from "@/services/auth/auth-middleware";

export async function GET(request: NextRequest) {
  try {
    await requireUser(request);
    const id = request.nextUrl.searchParams.get("id");
    if (!id) {
      return NextResponse.json({ data: [] });
    }
    if (!isValidMigrationId(id)) {
      return NextResponse.json(
        { error: "Invalid migration_id" },
        { status: 400 },
      );
    }
    const progress = await resolveMigrationProgress(id);
    if (!progress) {
      return NextResponse.json({ error: "Progress not found" }, { status: 404 });
    }
    return NextResponse.json({ data: progress });
  } catch (err) {
    return errorResponse(err);
  }
}
