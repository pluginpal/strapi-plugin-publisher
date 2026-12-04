import { beforeEach, describe, expect, it, vi } from 'vitest';
import actionService from '../../server/services/action-service';
import { createStrapi, ACTION_UID } from '../helpers/strapi';

const inMinutes = (minutes) => new Date(Date.now() + minutes * 60 * 1000).toISOString();
const inSeconds = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();

// Runs the callbacks the code under test queued with setImmediate (they were queued first).
const flushImmediates = () => new Promise((resolve) => setImmediate(resolve));

describe('action service', () => {
	let strapi;
	let cronJobs;
	let getCronJobs;
	let publicationService;
	let actions;
	let service;

	beforeEach(() => {
		publicationService = { toggle: vi.fn().mockResolvedValue() };
		let services;
		({ strapi, cronJobs, getCronJobs, services } = createStrapi({
			services: { publicationService },
		}));
		// The action service extends Strapi's real core service, which stores the actions with the
		// (fake) Document Service.
		actions = strapi.documents(ACTION_UID);
		service = actionService({ strapi });
		// Registered like in Strapi, because a stale cron job reschedules itself through
		// getPluginService('action').
		services.action = service;
	});

	describe('create (scheduling a publish/unpublish action)', () => {
		it('saves the action and schedules a cron job at executeAt', async () => {
			const executeAt = inMinutes(10);
			const action = { documentId: 'action-1', mode: 'publish', executeAt };
			actions.create.mockResolvedValue(action);
			const params = { data: { mode: 'publish', executeAt, entityId: 'article-1' } };

			await expect(service.create(params)).resolves.toBe(action);

			expect(actions.create).toHaveBeenCalledWith(expect.objectContaining(params));
			expect(getCronJobs('publisherAction_action-1')).toHaveLength(1);
			expect(cronJobs['publisherAction_action-1'].options).toEqual(new Date(executeAt));
		});

		it.each([-60000, 0])('delays an already-due action by one minute (offset %i ms)', async (offset) => {
			const now = Date.parse('2026-12-04T10:00:00.000Z');
			vi.spyOn(Date, 'now').mockReturnValue(now);
			const executeAt = new Date(now + offset).toISOString();
			const action = { documentId: 'action-1', mode: 'publish', executeAt };
			actions.create.mockResolvedValue(action);

			await expect(service.create({ data: { executeAt } })).resolves.toBe(action);

			expect(getCronJobs('publisherAction_action-1')).toHaveLength(1);
			expect(cronJobs['publisherAction_action-1'].options).toEqual(new Date(now + 60000));
			expect(action.executeAt).toBe(executeAt);
			expect(publicationService.toggle).not.toHaveBeenCalled();
		});
	});

	describe('cron registration failures', () => {
		it.each([-60000, 600000])('logs the actual run time and rethrows the original error (offset %i ms)', async (offset) => {
			const now = Date.parse('2026-12-04T10:00:00.000Z');
			vi.spyOn(Date, 'now').mockReturnValue(now);
			const executeAt = new Date(now + offset).toISOString();
			const action = { documentId: 'action-1', mode: 'publish', executeAt };
			actions.create.mockResolvedValue(action);
			const error = new Error('private configuration');
			error.stack = 'Error: private configuration\n at cloud-cronjob-runner/register.js:1:1';
			strapi.cron.add.mockImplementationOnce(() => { throw error; });

			await expect(service.create({ data: { executeAt } })).rejects.toBe(error);

			const { options } = strapi.cron.add.mock.calls[0][0]['publisherAction_action-1'];
			expect(options).toEqual(new Date(offset <= 0 ? now + 60000 : now + offset));
			expect(action.executeAt).toBe(executeAt);
			expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining(
				`Cron registration failed for action action-1 (runner=cloud-cronjob-runner, optionsType=Date, scheduledAt=${options.toISOString()}).`
			));
			expect(strapi.log.error).not.toHaveBeenCalledWith(expect.stringContaining('private configuration'));
		});
	});

	describe('update (rescheduling an action)', () => {
		it('replaces the cron job with one at the new time', async () => {
			actions.create.mockResolvedValue({ documentId: 'action-1', executeAt: inMinutes(10) });
			await service.create({ data: {} });
			strapi.cron.add.mockClear();
			const newTime = inMinutes(30);
			actions.update.mockResolvedValue({ documentId: 'action-1', executeAt: newTime });

			await service.update('action-1', { data: { executeAt: newTime } });

			expect(strapi.cron.remove).toHaveBeenCalledWith('publisherAction_action-1');
			expect(actions.update).toHaveBeenCalledWith(
				expect.objectContaining({ documentId: 'action-1', data: { executeAt: newTime } })
			);
			expect(getCronJobs('publisherAction_action-1')).toHaveLength(1);
			expect(cronJobs['publisherAction_action-1'].options).toEqual(new Date(newTime));
			expect(strapi.cron.remove.mock.invocationCallOrder[0]).toBeLessThan(
				strapi.cron.add.mock.invocationCallOrder[0]
			);
		});

		it('passes the query params on to the Document Service', async () => {
			actions.update.mockResolvedValue({ documentId: 'action-1', executeAt: inMinutes(30) });
			const params = { data: { executeAt: inMinutes(30) }, fields: ['executeAt'] };

			await service.update('action-1', params);

			expect(actions.update).toHaveBeenCalledWith(
				expect.objectContaining({ ...params, documentId: 'action-1' })
			);
		});

		it('replaces a future job with a delayed job when moved into the past', async () => {
			const now = Date.parse('2026-12-04T10:00:00.000Z');
			vi.spyOn(Date, 'now').mockReturnValue(now);
			actions.create.mockResolvedValue({ documentId: 'action-1', executeAt: inMinutes(10) });
			await service.create({ data: {} });
			const executeAt = inMinutes(-10);
			const action = { documentId: 'action-1', mode: 'publish', executeAt };
			actions.update.mockResolvedValue(action);

			await expect(service.update('action-1', { data: { executeAt } })).resolves.toBe(action);

			expect(getCronJobs('publisherAction_action-1')).toHaveLength(1);
			expect(cronJobs['publisherAction_action-1'].options).toEqual(new Date(now + 60000));
			expect(action.executeAt).toBe(executeAt);
			expect(publicationService.toggle).not.toHaveBeenCalled();
		});
	});

	describe('delete (cancelling an action)', () => {
		it('removes the cron job and the action', async () => {
			actions.create.mockResolvedValue({ documentId: 'action-1', executeAt: inMinutes(10) });
			await service.create({ data: {} });
			actions.delete.mockResolvedValue({ documentId: 'action-1', entries: [{ id: 1 }] });

			await expect(service.delete('action-1', { fields: ['mode'] })).resolves.toEqual({
				deletedEntries: 1,
			});

			expect(getCronJobs('publisherAction_action-1')).toEqual([]);
			expect(cronJobs).not.toHaveProperty('publisherAction_action-1');
			expect(strapi.log.info).toHaveBeenCalledWith(
				expect.stringContaining('Removed cron job for action action-1')
			);
			expect(actions.delete).toHaveBeenCalledWith(
				expect.objectContaining({ documentId: 'action-1', fields: ['mode'] })
			);
		});

		// E.g. the action was scheduled on another instance, or its executeAt was in the past.
		it('deletes an action without a cron job on this instance without a warning', async () => {
			actions.delete.mockResolvedValue({ documentId: 'action-1', entries: [{ id: 1 }] });

			await service.delete('action-1');

			expect(strapi.cron.remove).toHaveBeenCalledWith('publisherAction_action-1');
			expect(strapi.log.warn).not.toHaveBeenCalled();
			expect(strapi.log.info).toHaveBeenCalledWith(
				expect.stringContaining('No cron job to remove for action action-1 on this instance')
			);
			expect(strapi.log.info).not.toHaveBeenCalledWith(
				expect.stringContaining('Removed cron job')
			);
			expect(actions.delete).toHaveBeenCalledWith(
				expect.objectContaining({ documentId: 'action-1' })
			);
		});
	});

	describe('the scheduled cron job', () => {
		const scheduleAndGetTask = async (mode = 'publish') => {
			actions.create.mockResolvedValue({
				documentId: 'action-1',
				mode,
				executeAt: inMinutes(10),
			});
			await service.create({ data: {} });
			return cronJobs['publisherAction_action-1'].task;
		};

		// The action as the job finds it in the database when it fires on time.
		const dueAction = (overrides = {}) => ({
			documentId: 'action-1',
			mode: 'publish',
			entityId: 'article-1',
			executeAt: inMinutes(0),
			...overrides,
		});

		it.each(['publish', 'unpublish'])('executes the %s action and removes itself', async (mode) => {
			const task = await scheduleAndGetTask(mode);
			const current = dueAction({ mode });
			actions.findOne.mockResolvedValue(current);

			await task();

			expect(actions.findOne).toHaveBeenCalledWith({ documentId: 'action-1' });
			expect(publicationService.toggle).toHaveBeenCalledWith(current, mode);
			expect(getCronJobs('publisherAction_action-1')).toEqual([]);
		});

		it('uses the latest version of the action', async () => {
			const task = await scheduleAndGetTask('publish');
			actions.findOne.mockResolvedValue(dueAction({ mode: 'unpublish' }));

			await task();

			expect(publicationService.toggle).toHaveBeenCalledWith(expect.anything(), 'unpublish');
		});

		it('reschedules an overdue job moved into the future even within the usual tolerance', async () => {
			actions.create.mockResolvedValue(dueAction({ executeAt: inMinutes(-5) }));
			await service.create({ data: {} });
			const task = cronJobs['publisherAction_action-1'].task;
			const executeAt = inSeconds(30);
			actions.findOne.mockResolvedValue(dueAction({ executeAt }));

			await task();
			await flushImmediates();

			expect(publicationService.toggle).not.toHaveBeenCalled();
			expect(getCronJobs('publisherAction_action-1')).toHaveLength(1);
			expect(cronJobs['publisherAction_action-1'].options).toEqual(new Date(executeAt));
		});

		it('skips an action that was deleted in the meantime', async () => {
			const task = await scheduleAndGetTask();
			actions.findOne.mockResolvedValue(null);

			await task();

			expect(publicationService.toggle).not.toHaveBeenCalled();
			expect(cronJobs).not.toHaveProperty('publisherAction_action-1');
		});

		it('logs errors and still removes itself', async () => {
			const task = await scheduleAndGetTask();
			actions.findOne.mockResolvedValue(dueAction());
			publicationService.toggle.mockRejectedValue(new Error('boom'));

			await expect(task()).resolves.toBeUndefined();

			expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
			expect(cronJobs).not.toHaveProperty('publisherAction_action-1');
		});

		// Cron jobs only exist in the process that scheduled them. When another instance handled a
		// reschedule, this instance still has a job at the old time (issue #229).
		describe('when executeAt was changed on another instance (#229)', () => {
			it('skips a job that is not due yet and reschedules it at the stored time', async () => {
				const task = await scheduleAndGetTask();
				const storedExecuteAt = inMinutes(60);
				actions.findOne.mockResolvedValue(dueAction({ executeAt: storedExecuteAt }));

				await task();

				expect(publicationService.toggle).not.toHaveBeenCalled();
				expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('not due yet'));
				// The stale job is removed first and only rescheduled afterwards, because removing a job
				// removes every job with that name.
				expect(getCronJobs('publisherAction_action-1')).toEqual([]);

				await flushImmediates();

				expect(getCronJobs('publisherAction_action-1')).toHaveLength(1);
				expect(cronJobs['publisherAction_action-1'].options).toEqual(new Date(storedExecuteAt));
			});

			it('executes an action that is due within the 60 second tolerance', async () => {
				const task = await scheduleAndGetTask();
				const current = dueAction({ executeAt: inSeconds(30) });
				actions.findOne.mockResolvedValue(current);

				await task();
				await flushImmediates();

				expect(publicationService.toggle).toHaveBeenCalledWith(current, 'publish');
				expect(strapi.log.warn).not.toHaveBeenCalled();
				expect(getCronJobs('publisherAction_action-1')).toEqual([]);
			});

			it('executes an action whose executeAt was moved to an earlier time', async () => {
				const task = await scheduleAndGetTask();
				const current = dueAction({ executeAt: inMinutes(-5) });
				actions.findOne.mockResolvedValue(current);

				await task();
				await flushImmediates();

				expect(publicationService.toggle).toHaveBeenCalledWith(current, 'publish');
				expect(getCronJobs('publisherAction_action-1')).toEqual([]);
			});

			it('logs an error instead of crashing when rescheduling fails', async () => {
				const task = await scheduleAndGetTask();
				actions.findOne.mockResolvedValue(dueAction({ executeAt: inMinutes(60) }));
				strapi.cron.add.mockImplementationOnce(() => {
					throw new Error('cron unavailable');
				});

				await task();
				await flushImmediates();

				expect(strapi.log.error).toHaveBeenCalledWith(
					expect.stringContaining('Could not reschedule action action-1: cron unavailable')
				);
				expect(publicationService.toggle).not.toHaveBeenCalled();
				expect(getCronJobs('publisherAction_action-1')).toEqual([]);
			});
		});
	});
});
