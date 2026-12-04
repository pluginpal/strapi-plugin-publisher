import getPluginService from '../utils/getPluginService';
import logMessage from '../utils/logMessage';

const ACTION_UID = 'plugin::publisher.action';
const BATCH_SIZE = 100;

/**
 * Load every action, in batches. Not through the core service's `find`: like the REST API, that
 * caps the page size at `api.rest.maxLimit` (100 in a new Strapi app), which would silently skip
 * the other actions. The Document Service has no such limit. Sorted by id, so the batches don't
 * overlap or skip actions.
 */
const findAllActions = async (strapi) => {
	const actions = [];
	for (let start = 0; ; start += BATCH_SIZE) {
		const batch = await strapi
			.documents(ACTION_UID)
			.findMany({ sort: 'id', start, limit: BATCH_SIZE });
		actions.push(...batch);
		if (batch.length < BATCH_SIZE) {
			return actions;
		}
	}
};

const registerCronTasks = ({ strapi }) => {
	// On startup, schedule cron jobs for all existing actions that are in the future
	// and execute actions that should have already been executed
	const scheduleExistingActions = async () => {
		try {
			// Load all pending actions before executing any: executing an action deletes it, which
			// would shift the batches.
			const allActions = await findAllActions(strapi);

			const now = new Date();
			const futureActions = [];
			const pastActions = [];

			// Separate actions into past and future
			for (const record of allActions) {
				const executeAt = new Date(record.executeAt);
				if (executeAt > now) {
					futureActions.push(record);
				} else {
					pastActions.push(record);
				}
			}

			strapi.log.info(logMessage(`Found ${pastActions.length} past actions to execute and ${futureActions.length} future actions to schedule on startup.`));

			// Execute past actions immediately
			for (const record of pastActions) {
				try {
					await getPluginService('publicationService').toggle(record, record.mode);
					strapi.log.info(logMessage(`Executed overdue action ${record.documentId}`));
				} catch (error) {
					strapi.log.error(logMessage(`Error executing overdue action ${record.documentId}: ${error.message}`));
				}
			}

			// Schedule cron jobs for all future actions
			for (const record of futureActions) {
				getPluginService('action').scheduleCronJob(record);
			}
		} catch (error) {
			strapi.log.error(logMessage(`Error scheduling existing actions on startup: ${error.message}`));
		}
	};

	// Schedule existing actions after Strapi is fully started
	// Using setImmediate to ensure all services are initialized
	setImmediate(() => {
		scheduleExistingActions();
	});
};

export default registerCronTasks;
