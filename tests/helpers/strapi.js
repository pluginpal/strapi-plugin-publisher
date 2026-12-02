import { vi } from 'vitest';
import emitService from '../../server/services/emit-service';
import permissionService from '../../server/services/permission-service';
import settingsService from '../../server/services/settings-service';

export const ACTION_UID = 'plugin::publisher.action';
export const ARTICLE_UID = 'api::article.article';

/**
 * A fake document service for one content type. Every method is a mock, so tests can set
 * return values and check how the plugin called it.
 */
const createDocumentService = () => ({
	findOne: vi.fn().mockResolvedValue(null),
	findMany: vi.fn().mockResolvedValue([]),
	create: vi.fn(),
	update: vi.fn(),
	// Like the Document Service: the documentId and the deleted entries (locales).
	delete: vi.fn().mockResolvedValue({ documentId: 'doc', entries: [] }),
	publish: vi.fn().mockResolvedValue({ documentId: 'doc', entries: [] }),
	unpublish: vi.fn().mockResolvedValue({ documentId: 'doc', entries: [] }),
});

/**
 * A fake of the content manager's `populate-builder` service: `populateBuilder(uid)` returns a
 * chainable builder like the real one. There is one builder per fake, available as
 * `populateBuilder.builder`, so tests can check the calls or change what `build()` resolves to
 * (`'*'` by default).
 */
const createPopulateBuilder = () => {
	const builder = {
		populateFromQuery: vi.fn(() => builder),
		populateDeep: vi.fn(() => builder),
		countRelations: vi.fn(() => builder),
		build: vi.fn(async () => '*'),
	};
	const populateBuilder = vi.fn(() => builder);
	populateBuilder.builder = builder;
	return populateBuilder;
};

/**
 * A fake of the content manager's `permission-checker` service. `create()` always returns the same
 * checker (`permissionChecker.checker`), whose `cannot.publish(entity)` uses `canPublish(entity)`.
 * Like the real one, it is called without an entity to check whether the user has any publish
 * permission on the content type, and with an entity to check its conditions and locale.
 */
export const createPermissionChecker = ({ canPublish = () => true, permissionQuery = {} } = {}) => {
	const checker = {
		cannot: { publish: vi.fn((entity) => !canPublish(entity)) },
		sanitizedQuery: { publish: vi.fn(async () => permissionQuery) },
	};
	return { create: vi.fn(() => checker), checker };
};

/**
 * Plugin config as it ends up after Strapi merged the user config with the defaults
 * (server/config/index.js). All hooks are mocks.
 */
export const createConfig = (overrides = {}) => ({
	enabled: true,
	actions: { syncFrequency: '*/1 * * * *' },
	components: { dateTimePicker: { step: 5 } },
	...overrides,
	hooks: {
		beforePublish: vi.fn(),
		afterPublish: vi.fn(),
		beforeUnpublish: vi.fn(),
		afterUnpublish: vi.fn(),
		...overrides.hooks,
	},
});

/**
 * Minimal stand-in for the global `strapi` object with just the APIs the plugin uses.
 * It is also installed as `global.strapi`, because the plugin uses the global in some places.
 *
 * - `services` replaces or adds plugin services (e.g. a mocked publicationService); the real
 *   settingsService, emitService and permissionService are used by default.
 * - `contentTypes` and `components` are the models, keyed by uid (`strapi.contentType(uid)`,
 *   `strapi.contentTypes`, `strapi.components`).
 * - `contentManagerServices` replaces or adds services of the content-manager plugin; by default
 *   it only has a fake `populate-builder` (see createPopulateBuilder). Pass a
 *   `permission-checker` (createPermissionChecker) to use the permissionService.
 *
 * - `defaultLocale` is the default locale of the i18n plugin (`en`, like in a new Strapi app); pass
 *   `null` for an app without the i18n plugin.
 *
 * Like in Strapi, `strapi.plugin(name)` is undefined for plugins other than `publisher`,
 * `content-manager` and `i18n`, and the cron service keeps every job that is added, also when two
 * jobs have the same name (`getCronJobs(name)`).
 */
export const createStrapi = ({
	config = createConfig(),
	services = {},
	contentTypes = {},
	components = {},
	contentManagerServices = {},
	defaultLocale = 'en',
} = {}) => {
	const documentServices = {};
	const documents = vi.fn((uid) => {
		documentServices[uid] ??= createDocumentService();
		return documentServices[uid];
	});
	documents.use = vi.fn();

	const dbQueries = {};
	// The last job added per name, and every added job (Strapi's cron service keeps both when a
	// name is added twice). Like Strapi's `strapi.cron.jobs`, the list holds `{ name, options, job }`.
	const cronJobs = {};
	let scheduledCronJobs = [];
	const getCronJobs = (name) =>
		scheduledCronJobs.filter((job) => job.name === name).map(({ job }) => job);
	const pluginServices = {};
	const cmServices = { 'populate-builder': createPopulateBuilder(), ...contentManagerServices };

	const strapi = {
		documents,
		db: {
			query: vi.fn((uid) => {
				dbQueries[uid] ??= { update: vi.fn().mockResolvedValue({}) };
				return dbQueries[uid];
			}),
		},
		cron: {
			get jobs() {
				return scheduledCronJobs;
			},
			add: vi.fn((tasks) => {
				for (const [name, job] of Object.entries(tasks)) {
					scheduledCronJobs.push({ name, options: job.options, job });
					cronJobs[name] = job;
				}
			}),
			// Like Strapi's: removes every job with that name, and only throws without a name.
			remove: vi.fn((name) => {
				if (!name) throw new Error('You must provide a name to remove a cron job.');
				scheduledCronJobs = scheduledCronJobs.filter((job) => job.name !== name);
				delete cronJobs[name];
			}),
		},
		log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
		config: {
			get: vi.fn((key, defaultValue) => (key === 'plugin::publisher' ? config : defaultValue)),
		},
		eventHub: { emit: vi.fn().mockResolvedValue(undefined) },
		contentAPI: {
			sanitize: { output: vi.fn(async (entity) => ({ ...entity, sanitized: true })) },
		},
		getModel: vi.fn((uid) => ({ uid, modelName: uid.split('.').pop() })),
		contentType: vi.fn((uid) => contentTypes[uid] ?? { uid, attributes: {} }),
		contentTypes,
		components,
		entityValidator: { validateEntityCreation: vi.fn().mockResolvedValue(undefined) },
		plugin: vi.fn((name) => {
			if (name === 'publisher') {
				return { service: (serviceName) => pluginServices[serviceName] };
			}
			if (name === 'content-manager') {
				return {
					service: (serviceName) => {
						if (!cmServices[serviceName]) {
							throw new Error(
								`The fake content-manager has no "${serviceName}" service, pass it in createStrapi({ contentManagerServices }).`
							);
						}
						return cmServices[serviceName];
					},
				};
			}
			if (name === 'i18n' && defaultLocale !== null) {
				const locales = { getDefaultLocale: vi.fn(async () => defaultLocale) };
				return { service: (serviceName) => (serviceName === 'locales' ? locales : undefined) };
			}
			return undefined;
		}),
	};

	Object.assign(pluginServices, {
		settingsService: settingsService({ strapi }),
		emitService: emitService({ strapi }),
		permissionService: permissionService({ strapi }),
		...services,
	});

	vi.stubGlobal('strapi', strapi);
	return {
		strapi,
		config,
		documents: documentServices,
		dbQueries,
		cronJobs,
		getCronJobs,
		services: pluginServices,
		contentManagerServices: cmServices,
	};
};
