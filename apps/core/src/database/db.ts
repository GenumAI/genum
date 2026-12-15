import { PromptsRepository } from "./repositories/PromptsRepository";
import { TestcasesRepository } from "./repositories/TestcasesRepository";
import { PlaceholdersRepository } from "./repositories/PlaceholdersRepository";
import { UsersRepository } from "./repositories/UsersRepository";
import { OrganizationRepository } from "./repositories/OrganizationRepository";
import { ProjectRepository } from "./repositories/ProjectRepository";
import { AuthRepository } from "./repositories/AuthRepository";
import { FileRepository } from "./repositories/FileRepository";
import { prisma } from "@/database/prisma";
import { SystemRepository } from "./repositories/SystemRepository";
import { ErasureRepository } from "./repositories/ErasureRepository";
import { LanguageModelsRepository } from "./repositories/LanguageModelsRepository";
import { ProviderKeysRepository } from "./repositories/ProviderKeysRepository";
import { PromptChatsRepository } from "./repositories/PromptChatsRepository";
import { WorkerJobsRepository } from "./repositories/WorkerJobsRepository";
import { AlertIncidentsRepository } from "./repositories/AlertIncidentsRepository";
import { ModelNoticesRepository } from "./repositories/ModelNoticesRepository";
import { LogRetentionRepository } from "./repositories/LogRetentionRepository";

/**
 * centralized access to database repositories
 *
 * uses singleton pattern to ensure a single point of access
 * to all repositories in the application.
 *
 * advantages:
 * - no need to pass instance everywhere
 * - single point of access to the DB
 * - easy to mock for tests
 * - all repositories use the same PrismaClient (singleton)
 */
class Database {
	public readonly prompts: PromptsRepository;
	public readonly testcases: TestcasesRepository;
	public readonly placeholders: PlaceholdersRepository;
	public readonly users: UsersRepository;
	public readonly organization: OrganizationRepository;
	public readonly system: SystemRepository;
	public readonly project: ProjectRepository;
	public readonly auth: AuthRepository;
	public readonly file: FileRepository;
	public readonly erasure: ErasureRepository;
	public readonly languageModels: LanguageModelsRepository;
	public readonly providerKeys: ProviderKeysRepository;
	public readonly promptChats: PromptChatsRepository;
	public readonly workerJobs: WorkerJobsRepository;
	public readonly alertIncidents: AlertIncidentsRepository;
	public readonly modelNotices: ModelNoticesRepository;
	public readonly logRetention: LogRetentionRepository;

	constructor() {
		// all repositories use the same PrismaClient (singleton)
		this.system = new SystemRepository(prisma);
		// the only instance, so its default-model cache is shared by every caller
		this.languageModels = new LanguageModelsRepository(prisma);
		this.prompts = new PromptsRepository(prisma, this.system, this.languageModels);
		this.testcases = new TestcasesRepository(prisma);
		this.placeholders = new PlaceholdersRepository(prisma);
		this.users = new UsersRepository(prisma);
		this.organization = new OrganizationRepository(prisma);
		this.project = new ProjectRepository(prisma);
		this.auth = new AuthRepository(prisma);
		this.file = new FileRepository(prisma);
		this.erasure = new ErasureRepository(prisma, this.system);
		this.providerKeys = new ProviderKeysRepository(prisma);
		this.promptChats = new PromptChatsRepository(prisma);
		this.workerJobs = new WorkerJobsRepository(prisma);
		this.alertIncidents = new AlertIncidentsRepository(prisma);
		this.modelNotices = new ModelNoticesRepository(prisma);
		this.logRetention = new LogRetentionRepository(prisma);
	}
}

// Singleton instance
let dbInstance: Database | undefined;

/**
 * get Database instance (singleton)
 *
 * in development mode, use global variable to support hot-reload
 */
function getDatabase(): Database {
	if (process.env.NODE_ENV === "production") {
		if (!dbInstance) {
			dbInstance = new Database();
		}
		return dbInstance;
	} else {
		// in development mode, use global variable to support hot-reload
		if (!global.__database) {
			global.__database = new Database();
		}
		return global.__database;
	}
}

declare global {
	// eslint-disable-next-line no-var
	var __database: Database | undefined;
}

// export singleton instance
export const db = getDatabase();

// export class for typing (can be used in constructors and etc.)
export { Database };
