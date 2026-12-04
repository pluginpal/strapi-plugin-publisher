import { beforeEach, describe, expect, it, vi } from 'vitest';
import registerCronTasks from '../../server/config/cron-tasks';
import { ACTION_UID, createStrapi } from '../helpers/strapi';

const inMinutes = (minutes) => new Date(Date.now() + minutes * 60 * 1000).toISOString();

describe('scheduling existing actions on startup', () => {
	let strapi;
	let documents;
	let actionService;
	let publicationService;

	beforeEach(() => {
		actionService = { find: vi.fn(), scheduleCronJob: vi.fn() };
		publicationService = { toggle: vi.fn().mockResolvedValue() };
		({ strapi, documents } = createStrapi({
			services: { action: actionService, publicationService },
		}));
	});

	/**
	 * Stores these actions in the fake Document Service, which returns them like the real one:
	 * the `limit` actions from `start`.
	 */
	const storeActions = (actions) => {
		strapi
			.documents(ACTION_UID)
			.findMany.mockImplementation(async ({ start = 0, limit = actions.length } = {}) =>
				actions.slice(start, start + limit)
			);
	};

	const createActions = (count, executeAt) =>
		Array.from({ length: count }, (_, i) => ({
			documentId: `a${i + 1}`,
			mode: 'publish',
			executeAt,
		}));

	const startup = async () => {
		registerCronTasks({ strapi });
		// The actions are loaded in a setImmediate, once all services are ready.
		await vi.waitFor(() =>
			expect(
				strapi.log.info.mock.calls.length + strapi.log.error.mock.calls.length
			).toBeGreaterThan(0)
		);
		await new Promise((resolve) => setImmediate(resolve));
	};

	it('executes overdue actions right away and schedules future ones', async () => {
		const overduePublish = { documentId: 'a1', mode: 'publish', executeAt: inMinutes(-60) };
		const overdueUnpublish = { documentId: 'a2', mode: 'unpublish', executeAt: inMinutes(-1) };
		const future = { documentId: 'a3', mode: 'publish', executeAt: inMinutes(60) };
		storeActions([overduePublish, future, overdueUnpublish]);

		await startup();

		expect(publicationService.toggle).toHaveBeenCalledTimes(2);
		expect(publicationService.toggle).toHaveBeenCalledWith(overduePublish, 'publish');
		expect(publicationService.toggle).toHaveBeenCalledWith(overdueUnpublish, 'unpublish');
		expect(actionService.scheduleCronJob).toHaveBeenCalledTimes(1);
		expect(actionService.scheduleCronJob).toHaveBeenCalledWith(future);
	});

	it('loads more actions than api.rest.maxLimit, in batches through the Document Service', async () => {
		// A new Strapi app has `api.rest.maxLimit: 100`. The core service's `find` caps every
		// request at that limit, so the plugin used to schedule only the first 100 actions.
		const future = createActions(150, inMinutes(60));
		storeActions(future);

		await startup();

		expect(actionService.find).not.toHaveBeenCalled();
		expect(documents[ACTION_UID].findMany.mock.calls.map(([params]) => params)).toEqual([
			{ sort: 'id', start: 0, limit: 100 },
			{ sort: 'id', start: 100, limit: 100 },
		]);
		expect(actionService.scheduleCronJob).toHaveBeenCalledTimes(150);
		expect(actionService.scheduleCronJob).toHaveBeenCalledWith(future[149]);
		expect(strapi.log.info).toHaveBeenCalledWith(
			expect.stringContaining('Found 0 past actions to execute and 150 future actions')
		);
	});

	it('asks for one more batch when the last batch is exactly full', async () => {
		storeActions(createActions(200, inMinutes(60)));

		await startup();

		expect(documents[ACTION_UID].findMany).toHaveBeenCalledTimes(3);
		expect(documents[ACTION_UID].findMany).toHaveBeenLastCalledWith({
			sort: 'id',
			start: 200,
			limit: 100,
		});
		expect(actionService.scheduleCronJob).toHaveBeenCalledTimes(200);
	});

	it('loads all actions before executing overdue ones, which deletes them', async () => {
		const overdue = createActions(150, inMinutes(-1));
		storeActions(overdue);
		// Executing an action deletes it. If that happened between two batches, the second batch
		// would start 100 actions too far and skip actions.
		publicationService.toggle.mockImplementation(async () => {
			expect(documents[ACTION_UID].findMany).toHaveBeenCalledTimes(2);
		});

		await startup();

		expect(publicationService.toggle).toHaveBeenCalledTimes(150);
		expect(strapi.log.error).not.toHaveBeenCalled();
	});

	it('continues with the other actions when one fails', async () => {
		const failing = { documentId: 'a1', mode: 'publish', executeAt: inMinutes(-2) };
		const next = { documentId: 'a2', mode: 'publish', executeAt: inMinutes(-1) };
		storeActions([failing, next]);
		publicationService.toggle.mockRejectedValueOnce(new Error('boom'));

		await startup();

		expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('a1: boom'));
		expect(publicationService.toggle).toHaveBeenCalledWith(next, 'publish');
	});

	it('logs an error when the actions cannot be loaded', async () => {
		strapi.documents(ACTION_UID).findMany.mockRejectedValue(new Error('no such table: actions'));

		await startup();

		expect(strapi.log.error).toHaveBeenCalledWith(
			expect.stringContaining('no such table: actions')
		);
		expect(publicationService.toggle).not.toHaveBeenCalled();
	});
});
