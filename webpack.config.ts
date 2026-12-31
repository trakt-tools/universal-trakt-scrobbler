import 'dotenv/config';
import { ServiceValues } from '@models/Service';
import archiver from 'archiver';
import CircularDependencyPlugin from 'circular-dependency-plugin';
import DotenvPlugin from 'dotenv-webpack';
import fs from 'fs-extra';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import path from 'path';
import { TsconfigPathsPlugin } from 'tsconfig-paths-webpack-plugin';
import { Manifest as WebExtManifest } from 'webextension-polyfill';
import webpack, { ProgressPlugin } from 'webpack';
import packageJson = require('./package.json');

interface Environment {
	development: boolean;
	production: boolean;
	test: boolean;
	watch: boolean;
}

const BASE_PATH = process.cwd();
const loaders = {
	css: {
		loader: 'css-loader',
	},
	style: {
		loader: 'style-loader',
		options: {
			injectType: 'singletonStyleTag',
			insert: 'html',
		},
	},
};

class RunAfterBuildPlugin {
	callback: () => Promise<void>;

	constructor(callback: () => Promise<void>) {
		this.callback = callback;
	}

	apply = (compiler: webpack.Compiler) => {
		compiler.hooks.afterEmit.tapPromise('RunAfterBuild', this.callback);
	};
}

const plugins = {
	circularDependency: CircularDependencyPlugin,
	dotenv: DotenvPlugin,
	html: HtmlWebpackPlugin,
	progress: ProgressPlugin,
	runAfterBuild: RunAfterBuildPlugin,
	tsConfigPaths: TsconfigPathsPlugin,
};

const services: Record<string, ServiceValues> = {};
const serviceEntries: Record<string, string[]> = {};
const serviceImports: string[] = [];
const apiImports: string[] = [];

const loadServices = () => {
	const servicesDir = path.resolve(BASE_PATH, 'src', 'services');
	const serviceIds = fs.readdirSync(servicesDir).filter((fileName) => !fileName.endsWith('.ts'));
	for (const serviceId of serviceIds) {
		const serviceKey = serviceId
			.split('-')
			.map((word) => `${word[0].toUpperCase()}${word.slice(1)}`)
			.join('');
		const serviceDir = path.resolve(servicesDir, serviceId);
		const servicePath = path.resolve(serviceDir, `${serviceKey}Service.ts`);
		const serviceFile = fs.readFileSync(servicePath, 'utf-8');
		const { serviceDefinition } =
			/Service\((?<serviceDefinition>[\S\s]+?)\)/m.exec(serviceFile)?.groups ?? {};
		if (!serviceDefinition) {
			throw new Error(`No service matches for ${serviceId}`);
		}
		const service = JSON.parse(
			serviceDefinition
				.replace(/\r?\n|\r|\t/g, '')
				.replace(/(?<begin>[{,])(?<end>\w+?):/g, '$<begin>"$<end>":')
				.replace(/'/g, '"')
				.replace(/,(?<end>[\]}])/g, '$<end>')
		) as ServiceValues;
		services[service.id] = service;

		if (service.hasScrobbler) {
			serviceEntries[serviceId] = [`./src/services/${serviceId}/${serviceId}.ts`];
		}
		serviceImports.push(`import '@/${serviceId}/${serviceKey}Service';`);
		apiImports.push(`import '@/${serviceId}/${serviceKey}Api';`);
	}
};

const getWebpackConfig = (env: Environment): webpack.Configuration => {
	loadServices();

	let mode: 'production' | 'development';
	if (env.production) {
		mode = 'production';
	} else {
		mode = 'development';
	}
	return {
		devtool: env.production ? false : 'source-map',
		entry: {
			background: ['./src/modules/background/background.ts'],
			trakt: ['./src/modules/content/trakt/trakt.ts'],
			popup: ['./src/modules/popup/popup.tsx'],
			history: ['./src/modules/history/history.tsx'],
			options: ['./src/modules/options/options.tsx'],
			'kino-pub-auth': ['./src/modules/kino-pub-auth/kino-pub-auth.tsx'],
			...serviceEntries,
		},
		mode,
		module: {
			rules: [
				{
					test: /apis\.ts$/,
					// Runs before esbuild-loader, which drops comments like the placeholder below.
					enforce: 'pre',
					loader: 'string-replace-loader',
					options: {
						search: '// @import-services-apis',
						replace: apiImports.join('\n'),
					},
				},
				{
					test: /services\.ts$/,
					enforce: 'pre',
					loader: 'string-replace-loader',
					options: {
						search: '// @import-services',
						replace: serviceImports.join('\n'),
					},
				},
				{
					test: /\.woff2?$/,
					type: 'asset/resource',
					generator: {
						filename: 'fonts/[name][ext]',
					},
				},
				{
					test: /\.pug$/,
					loader: 'pug-loader',
				},
				{
					test: /\.(?:jpg|png)$/,
					type: 'asset/resource',
					generator: {
						filename: 'images/[name][ext]',
					},
				},
				{
					test: /\.css$/,
					use: [loaders.style, loaders.css],
				},
				{
					test: /\.(?:t|j)sx?$/,
					exclude: /(?:node_modules|bower_components)/,
					loader: 'esbuild-loader',
					options: {
						// Same as tsconfig.json. Without it, esbuild-loader targets ES2015 and rewrites async functions.
						target: 'es2020',
					},
				},
			],
		},
		output: {
			filename: '[name].js',
			path: path.resolve(BASE_PATH, 'build', 'output'),
			clean: true,
		},
		plugins: (() => {
			const titlePrefix = env.production ? '' : '[dev] ';
			return [
				new plugins.progress(),
				new plugins.html({
					template: './src/templates/main.pug',
					templateParameters: {
						title: `${titlePrefix}Universal Trakt Scrobbler - Popup`,
						script: 'popup.js',
					},
					filename: 'popup.html',
					inject: false,
				}),
				new plugins.html({
					template: './src/templates/main.pug',
					templateParameters: {
						title: `${titlePrefix}Universal Trakt Scrobbler - History`,
						script: 'history.js',
					},
					filename: 'history.html',
					inject: false,
				}),
				new plugins.html({
					template: './src/templates/main.pug',
					templateParameters: {
						title: `${titlePrefix}Universal Trakt Scrobbler - Options`,
						script: 'options.js',
					},
					filename: 'options.html',
					inject: false,
				}),
				new plugins.html({
					template: './src/templates/main.pug',
					templateParameters: {
						title: `${titlePrefix}Universal Trakt Scrobbler - Kino.pub Auth`,
						script: 'kino-pub-auth.js',
					},
					filename: 'kino-pub-auth.html',
					inject: false,
				}),
				new plugins.circularDependency({
					exclude: /node_modules/,
					include: /src/,
					failOnError: true,
				}),
				new plugins.dotenv({
					systemvars: true,
				}),
				...(env.test ? [] : [new plugins.runAfterBuild(() => runFinalSteps(env))]),
			];
		})(),
		resolve: {
			extensions: ['.js', '.ts', '.tsx', '.json'],
			plugins: [new plugins.tsConfigPaths()],
		},
		watch: !!(env.development && env.watch),
		watchOptions: {
			aggregateTimeout: 1000,
			ignored: /node_modules/,
			poll: 1000,
		},
	};
};

const getManifest = (browserName: string, isDev: boolean): string => {
	const manifest: Partial<WebExtManifest.WebExtensionManifest> & {
		key?: string;
		optional_host_permissions?: string[];
	} = {
		name: isDev ? '[dev] Universal Trakt Scrobbler' : 'Universal Trakt Scrobbler',
		version: packageJson.version,
		description: '__MSG_appDescription__',
		icons: {
			16: 'images/uts-icon-16.png',
			128: 'images/uts-icon-128.png',
		},
		content_scripts: [
			{
				js: ['trakt.js'],
				// Trakt redirects oauth callback from trakt.tv/apps to app.trakt.tv
				matches: ['*://*.trakt.tv/apps*', '*://app.trakt.tv/*'],
			},
		],
		default_locale: 'en',
	};
	switch (browserName) {
		case 'chrome': {
			manifest.manifest_version = 3;
			manifest.background = {
				service_worker: 'background.js',
			};
			manifest.optional_permissions = ['notifications'];
			manifest.optional_host_permissions = [
				'*://api.rollbar.com/*',
				...Object.values(services)
					.map((service) => service.hostPatterns)
					.flat(),
			];
			manifest.permissions = ['alarms', 'identity', 'scripting', 'storage', 'unlimitedStorage'];
			manifest.host_permissions = [
				'*://*.trakt.tv/*',
				'*://*.themoviedb.org/*',
				'*://*.uts.rafaelgomes.xyz/*',
			];
			manifest.action = {
				default_icon: {
					19: 'images/uts-icon-19.png',
					38: 'images/uts-icon-38.png',
				},
				default_popup: 'popup.html',
				default_title: isDev ? '[dev] Universal Trakt Scrobbler' : 'Universal Trakt Scrobbler',
			};
			if (process.env.CHROME_EXTENSION_KEY) {
				manifest.key = process.env.CHROME_EXTENSION_KEY;
			}
			break;
		}
		case 'firefox': {
			manifest.manifest_version = 2;
			manifest.background = {
				scripts: ['background.js'],
				persistent: false,
			};
			manifest.optional_permissions = [
				'cookies',
				'notifications',
				'tabs',
				'webRequest',
				'webRequestBlocking',
				'*://api.rollbar.com/*',
				...Object.values(services)
					.map((service) => service.hostPatterns)
					.flat(),
			];
			manifest.permissions = [
				'alarms',
				'identity',
				'storage',
				'unlimitedStorage',
				'*://*.trakt.tv/*',
				'*://*.themoviedb.org/*',
				'*://*.uts.rafaelgomes.xyz/*',
			];
			manifest.browser_action = {
				default_icon: {
					19: 'images/uts-icon-19.png',
					38: 'images/uts-icon-38.png',
				},
				default_popup: 'popup.html',
				default_title: isDev ? '[dev] Universal Trakt Scrobbler' : 'Universal Trakt Scrobbler',
			};
			// Uncomment this to connect to react-devtools
			// manifest.content_security_policy =
			// 	"script-src 'self' http://localhost:8097; object-src 'self'";
			manifest.browser_specific_settings = {
				gecko: {
					...(process.env.FIREFOX_EXTENSION_ID ? { id: process.env.FIREFOX_EXTENSION_ID } : {}),
					// The bundles use regex named capture groups and other ES2020 syntax (esbuild-loader's
					// target), so the lowest Firefox that runs them is 78.
					strict_min_version: '78.0',
				},
			};
			break;
		}
	}
	return JSON.stringify(manifest, null, 2);
};

const runFinalSteps = async (env: Environment) => {
	fs.copySync('./src/_locales', './build/output/_locales');

	const browsers = ['chrome', 'firefox'];
	const distPath = path.resolve(BASE_PATH, 'dist');
	if (!fs.existsSync(distPath)) {
		fs.mkdirSync(distPath);
	}

	for (const browser of browsers) {
		fs.copySync('./build/output', `./build/${browser}`);
		fs.writeFileSync(`./build/${browser}/manifest.json`, getManifest(browser, !env.production));

		const archive = archiver('zip', { zlib: { level: 9 } });
		// Dev builds use a -dev suffix so they cannot be confused with release assets.
		// Production: universal-trakt-scrobbler-<browser>-<version>.zip
		// Development: universal-trakt-scrobbler-<browser>-<version>-dev.zip
		const suffix = env.production ? '' : '-dev';
		const fileName = `universal-trakt-scrobbler-${browser}-${packageJson.version}${suffix}.zip`;
		await new Promise((resolve, reject) => {
			archive
				.pipe(fs.createWriteStream(path.resolve(distPath, fileName)))
				.on('finish', () => resolve(null))
				.on('error', (err) => reject(err));
			archive.directory(path.resolve(BASE_PATH, `./build/${browser}`), false);
			void archive.finalize();
		});
	}

	fs.rmSync('./build/output', { recursive: true });
};

export default getWebpackConfig;
