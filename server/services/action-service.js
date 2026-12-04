/**
 *  service
 */

import { factories } from '@strapi/strapi';
import getPluginService from '../utils/getPluginService';
import logMessage from '../utils/logMessage';

/**
 * How far in the future an action may still be considered due when its cron job
 * fires. Cron jobs are registered per process, so in a multi-instance setup an
 * instance can hold a job scheduled from an outdated `executeAt`. Anything
 * further out than this tolerance is treated as a stale job rather than as
 * clock jitter.
 */
const STALE_JOB_TOLERANCE_MS = 60 * 1000;
const OVERDUE_JOB_DELAY_MS = 60 * 1000;

export default factories.createCoreService('plugin::publisher.action', ({ strapi }) => ({
	/**
	 * Schedule a cron job for a specific action
	 */
	scheduleCronJob(action) {
		const taskName = `publisherAction_${action.documentId}`;
		const executeAt = new Date(action.executeAt);
		const now = Date.now();
		const isOverdue = executeAt.getTime() <= now;

		// Cron needs a future time. Delay only the job, not the stored date used as publishedAt.
		const runAt = isOverdue ? new Date(now + OVERDUE_JOB_DELAY_MS) : executeAt;

		const scheduledAt = runAt.toISOString();
		strapi.log.info(logMessage(`Scheduling cron job for action ${action.documentId} at ${scheduledAt}`));

		const jobs = {
			[taskName]: {
				async task() {
					// Set when this job turned out to be stale, so it can be
					// rescheduled after the outdated job has been removed.
					let staleAction = null;

					try {
						// Fetch the action again to ensure it still exists
						const currentAction = await strapi.documents('plugin::publisher.action').findOne({
							documentId: action.documentId,
						});

						if (!currentAction) {
							strapi.log.warn(logMessage(`Action ${action.documentId} no longer exists, skipping execution.`));
							return;
						}

						// `removeCronJob`/`scheduleCronJob` only affect the process that
						// handled the request, so another instance may still hold a job
						// registered from an older `executeAt`. Re-check against the
						// stored value instead of trusting the moment we were woken up.
						const dueInMs = new Date(currentAction.executeAt).getTime() - Date.now();

						// An expedited job was already due when it was registered. Any future
						// timestamp now means the action has been moved, not clock jitter.
						if (dueInMs > (isOverdue ? 0 : STALE_JOB_TOLERANCE_MS)) {
							staleAction = currentAction;
							strapi.log.warn(logMessage(`Action ${action.documentId} is not due yet (executeAt: ${new Date(currentAction.executeAt).toISOString()}), skipping stale cron job and rescheduling it.`));
							return;
						}

						// Execute the publication action
						await getPluginService('publicationService').toggle(currentAction, currentAction.mode);

						strapi.log.info(logMessage(`Successfully executed action ${action.documentId}`));
					} catch (error) {
						strapi.log.error(logMessage(`Error executing action ${action.documentId}: ${error.message}`));
					} finally {
						// Remove the cron job after execution
						strapi.cron.remove(taskName);

						// Rescheduling has to happen after the removal above, otherwise
						// the freshly registered job would be removed again.
						if (staleAction) {
							setImmediate(() => {
								// Nothing catches errors in a setImmediate callback, so an error here would
								// stop the process. Log it instead.
								try {
									getPluginService('action').scheduleCronJob(staleAction);
								} catch (error) {
									strapi.log.error(logMessage(`Could not reschedule action ${action.documentId}: ${error.message}`));
								}
							});
						}
					}
				},
				options: runAt,
			},
		};

		try {
			strapi.cron.add(jobs);
		} catch (error) {
			// Identify the Cloud runner when it appears in the original stack, without logging
			// the stack, job payload or configuration in this diagnostic.
			const runner = typeof error?.stack === 'string' && error.stack.includes('cloud-cronjob-runner')
				? 'cloud-cronjob-runner'
				: 'unknown';
			strapi.log.error(logMessage(
				`Cron registration failed for action ${action.documentId} (runner=${runner}, optionsType=Date, scheduledAt=${scheduledAt}).`
			));
			throw error;
		}
	},

	/**
	 * Remove a scheduled cron job
	 */
	removeCronJob(actionDocumentId) {
		const taskName = `publisherAction_${actionDocumentId}`;
		
		try {
			// `strapi.cron.remove` does not throw for an unknown task name, so without
			// this check the log would claim a removal even on instances that never
			// registered the job. That is normal: the job may have been scheduled on
			// another instance, or never (an executeAt in the past).
			const hadLocalJob = Array.isArray(strapi.cron.jobs)
				&& strapi.cron.jobs.some((jobSpec) => jobSpec?.name === taskName);

			strapi.cron.remove(taskName);

			if (hadLocalJob) {
				strapi.log.info(logMessage(`Removed cron job for action ${actionDocumentId}`));
			} else {
				strapi.log.info(logMessage(`No cron job to remove for action ${actionDocumentId} on this instance.`));
			}
		} catch (error) {
			strapi.log.warn(logMessage(`Could not remove cron job ${taskName}: ${error.message}`));
		}
	},

	/**
	 * Override create to schedule cron job
	 */
	async create(...args) {
		const result = await super.create(...args);
		
		// Schedule the cron job for this action
		this.scheduleCronJob(result);
		
		return result;
	},

	/**
	 * Override update to reschedule cron job
	 */
	async update(documentId, ...args) {
		// Remove the old cron job
		this.removeCronJob(documentId);
		
		const result = await super.update(documentId, ...args);
		
		// Schedule a new cron job with updated data
		this.scheduleCronJob(result);
		
		return result;
	},

	/**
	 * Override delete to remove cron job
	 */
	async delete(documentId, ...args) {
		// Remove the cron job before deleting
		this.removeCronJob(documentId);
		
		const result = await super.delete(documentId, ...args);
		
		return result;
	},
}));
