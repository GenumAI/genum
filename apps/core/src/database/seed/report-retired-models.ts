import "dotenv/config";
import { db } from "@/database/db";
import { prisma } from "@/database/prisma";
import { migrateRetiredModelPrompts } from "./retired-models";

/**
 * Dry run of the seed's move off shut-down models: lists every prompt it would move, and to
 * which model, without writing anything. Read-only, so it is safe against production.
 */
async function main() {
	console.log("Dry run: nothing is written.");
	// The system user only authors the commits a real run would make; no id is needed here.
	await migrateRetiredModelPrompts(db, 0, { dryRun: true });
}

main()
	.catch((e) => {
		console.error("❌ Report failed:", e);
		process.exit(1);
	})
	.finally(async () => {
		await prisma.$disconnect();
	});
