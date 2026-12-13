# strapi-plugin-publisher

A plugin for [Strapi](https://github.com/strapi/strapi) that provides the ability to easily schedule publishing and unpublishing of any content type.

[![Downloads](https://img.shields.io/npm/dm/strapi-plugin-publisher?style=for-the-badge)](https://img.shields.io/npm/dm/strapi-plugin-publisher?style=for-the-badge)
[![Install size](https://img.shields.io/npm/l/strapi-plugin-publisher?style=for-the-badge)](https://img.shields.io/npm/l/strapi-plugin-publisher?style=for-the-badge)
[![Package version](https://img.shields.io/github/v/release/PluginPal/strapi-plugin-publisher?style=for-the-badge)](https://img.shields.io/github/v/release/PluginPal/strapi-plugin-publisher?style=for-the-badge)

## Requirements

The installation requirements are the same as Strapi itself and can be found in the documentation on the [Quick Start](https://strapi.io/documentation/developer-docs/latest/getting-started/quick-start.html) page in the Prerequisites info card.

### Supported Strapi versions

- Strapi ^4.x.x (use `strapi-plugin-publisher@^1`)
- Strapi ^5.2.x (use `strapi-plugin-publisher@^2`)

**NOTE**: While this plugin may work with the older Strapi versions, they are not supported, it is always recommended to use the latest version of Strapi.

## Installation

```sh
npm install strapi-plugin-publisher
```

**or**

```sh
yarn add strapi-plugin-publisher
```

## Configuration

### Enable the plugin

The plugin configuration is stored in a config file located at ./config/plugins.js. If this file doesn't exists, you will need to create it.


A sample configuration

```javascript
module.exports = ({ env }) => ({
  // ..
	'publisher': {
		enabled: true,
		config: {
				hooks: {
					beforePublish: async ({ strapi, uid, entity }) => {
						// Return false to prevent publish; any other value (or no return) allows it
						console.log('beforePublish');
						// return false
					},
					afterPublish: async ({ strapi, uid, entity }) => {
						console.log('afterPublish');
					},
					beforeUnpublish: async ({ strapi, uid, entity }) => {
						// Return false to prevent unpublish; any other value (or no return) allows it
						console.log('beforeUnpublish');
						// return false
					},
					afterUnpublish: async ({ strapi, uid, entity }) => {
						console.log('afterUnpublish');
					},
				},
		},
	},
	// ..
});
```

### TypeScript example (config/plugins.ts)

If you are using a TypeScript Strapi app with ESM and a `config/plugins.ts` file, you can configure the plugin like this:

```ts
import type { Strapi } from '@strapi/strapi';

export default ({ env }: { env: (key: string, def?: any) => any }) => ({
  publisher: {
    enabled: true,
    config: {
      hooks: {
        beforePublish: async ({ strapi, uid, entity }: { strapi: Strapi; uid: string; entity: any }) => {
          // Return false to prevent publish; any other value (or no return) allows it
          console.log('beforePublish');
          // return false
        },
        afterPublish: async ({ strapi, uid, entity }: { strapi: Strapi; uid: string; entity: any }) => {
          console.log('afterPublish');
          // Post-publish side effects
        },
        beforeUnpublish: async ({ strapi, uid, entity }: { strapi: Strapi; uid: string; entity: any }) => {
          // Return false to prevent unpublish; any other value (or no return) allows it
          console.log('beforeUnpublish');
          // return false
        },
        afterUnpublish: async ({ strapi, uid, entity }: { strapi: Strapi; uid: string; entity: any }) => {
          console.log('afterUnpublish');
        },
      },
    },
  },
});
```

### The Complete Plugin Configuration  Object

| Property                         | Description                                                                      | Type     | Default | Required |
|----------------------------------|----------------------------------------------------------------------------------|----------| ------- | -------- |
| actions                          | Settings associated with any actions.                                            | Object   | {} | No |
| actions.syncFrequency            | The frequency to check for actions to run. It is a cron expression               | String   | '*/1 * * * *' | No |
| components                       | Settings associated with any of the plugins components                           | Object   | {} | No |
| components.dateTimePicker        | Settings associated with the DateTimePicker component used to set action times   | Object   | {} | No |
| components.dateTimePicker.step   | The step between the numbers displayed for the time section of the DateTimePicker | Number   | 1 | No |
| components.dateTimePicker.locale | Allows to enforce another locale to change the date layout                       | String   | browser locale | No |
| hooks.beforePublish              | An async function that runs before a content type is published. Return false to cancel publish.                   | Function | () => {} | No |
| hooks.afterPublish               | An async function that runs after a content type is published                    | Function | () => {} | No |
| hooks.beforeUnpublish            | An async function that runs before a content type is un-published. Return false to cancel unpublish.                | Function | () => {} | No |
| hooks.afterUnpublish             | An async function that runs after a content type is un-published                 | Function | () => {} | No |
| contentTypes                     | A list of content type uids where the publish actions should be displayed        | Array<String> | All content types | No |

### Enable server cron

The `cron.enabled` configuration option needs to be set to true in [Server Configuration](https://docs.strapi.io/developer-docs/latest/setup-deployment-guides/configurations/required/server.html#server-configuration) for the plugin to work.

### Multi-instance / clustered deployments

When Strapi runs on multiple containers or nodes (for example ECS, Kubernetes, or other redundant services), the same scheduled action may be executed more than once. 
This behavior is discussed in [issue #194](https://github.com/pluginpal/strapi-plugin-publisher/issues/194).

Common workarounds reported in that issue include:

- use `beforePublish` and `beforeUnpublish` to allow only one instance to execute the action
- use a shared lock such as Redis
- use database row locking on the `actions` table

Since `strapi-plugin-publisher@2.0.4`, returning `false` from `beforePublish` and `beforeUnpublish` cleanly aborts the action without throwing an error. This makes it possible to implement your own coordination logic in multi-instance deployments.

```javascript
module.exports = ({ env }) => ({
  publisher: {
    enabled: true,
    config: {
      hooks: {
        beforePublish: async ({ strapi, uid, entity }) => {
          const shouldRunOnThisInstance = env.bool('PLUGIN_PUBLISHER_ENABLED', false);

          if (!shouldRunOnThisInstance) {
            strapi.log.info(`Skipping publish for ${uid}:${entity.documentId} on this instance.`);
            return false;
          }

          return true;
        },
        beforeUnpublish: async ({ strapi, uid, entity }) => {
          const shouldRunOnThisInstance = env.bool('PLUGIN_PUBLISHER_ENABLED', false);

          if (!shouldRunOnThisInstance) {
            strapi.log.info(`Skipping unpublish for ${uid}:${entity.documentId} on this instance.`);
            return false;
          }

          return true;
        },
      },
    },
  },
});
```

For example, some teams use an environment variable to let only one instance proceed, while others use Redis locking or transactional row locking (`FOR UPDATE NOWAIT`) on the `actions` table. See [issue #194](https://github.com/pluginpal/strapi-plugin-publisher/issues/194) for additional background and implementation details.

## Usage

Once the plugin has been installed, configured and enabled a `Publisher` section will be added to the `informations` section of the edit view for all content types (single + collection) that have `draftAndPublish` enabled. The `Publisher` section will provide the ability to schedule publishing and unpublishing of the content type. Every scheduled date runs at its exact time as a cron job of the Strapi server (see [Enable server cron](#enable-server-cron)). Dates that passed while the server was not running are executed when it starts.

> If the Publisher section does not appear in the admin after the plugin is enabled then a clean rebuild of the admin is required. This can be done by deleting the generated `.cache` and `build` folders and then re-running the `develop` command. 

### Permissions

Scheduling, editing and deleting a (un)publish date requires the same permission as publishing directly: the Content Manager `Publish` permission for that content type (including its conditions and locales) on the user's role. Users without it can't manage scheduled dates through the admin API either, and only see the scheduled dates of content types they are allowed to read.

The Content API routes (`/api/publisher/actions`) are not affected by this; access to them is managed with the Users & Permissions plugin or API token permissions.

### Locales

For content types that are localized with the i18n plugin, every locale of an entry has its own (un)publish dates. The `Publisher` section shows the dates of the locale you are editing, and scheduling a date in one locale doesn't change the other locales.

When you schedule an action through the API, pass the locale in `data.locale`. An action without a locale is executed in the default locale, so the `Publisher` section of the default locale also shows it, and it can be changed or cancelled there.

### Single Content Type

![Sample single content type publisher section](https://github.com/PluginPal/strapi-plugin-publisher/blob/master/assets/single.png?raw=true)

### Collection Content Type

![Sample collection content type publisher section](https://github.com/PluginPal/strapi-plugin-publisher/blob/master/assets/collection.png?raw=true)

### Adding a (un)publish date

Navigate to the entity record that should be (un)published, under the `informations` section click the `Add a (un)publish date` button. Enter in the date and click save, the entity record will then be (un)published at the specified time.

![default](https://github.com/PluginPal/strapi-plugin-publisher/blob/master/assets/default.png?raw=true)

![Add a (un)publish date](https://github.com/PluginPal/strapi-plugin-publisher/blob/master/assets/add.png?raw=true)

### Editing a (un)publish date

Navigate to the entity record that requires its date changed, under the `informations` section click the `Edit (un)publish date` button. Enter in the new date and click save.

![Edit a (un)publish date](https://github.com/PluginPal/strapi-plugin-publisher/blob/master/assets/edit-delete.png?raw=true)

### Cancelling an unsaved date

In the Publisher panel, click **Cancel** to close the publish or unpublish date picker and discard unsaved changes. When adding a date, the panel returns to the button for adding a date. When editing a saved date, the original date reappears and stays scheduled.

![Empty publish date picker with Cancel available and Save disabled](./assets/publish-blank.png)

![Publish date button shown again after cancelling a new date](./assets/publish-cancelled.png)

![Original saved publish date shown again after cancelling an edit](./assets/publish-saved-date-restored.png)

### Deleting a (un)publish date

Navigate to the entity record that contains the date that should be removed, under the `informations` section click the `Delete (un)publish date` button.

![Delete a (un)publish date](https://github.com/PluginPal/strapi-plugin-publisher/blob/master/assets/edit-delete.png?raw=true)

## Bugs

If any bugs are found please report them as a [Github Issue](https://github.com/PluginPal/strapi-plugin-publisher/issues)
