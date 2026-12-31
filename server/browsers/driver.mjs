// SPDX-License-Identifier: AGPL-3.0-or-later
// Drives a real browser through its maker's own driver (WebDriver): Safari on a Mac, Safari on an iPhone that Xcode
// simulates (`iphone`, or `iphone-18` for one with iOS 18), and Firefox. On Linux, `webkit` is a small browser with
// Safari's engine, to try these scripts with.

import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

const browsers = {
	safari: { driver: ['safaridriver', '-p'], wants: { browserName: 'safari' } },
	firefox: {
		driver: ['geckodriver', '-p'],
		wants: { browserName: 'firefox', 'moz:firefoxOptions': { args: ['-headless'] } },
	},
	webkit: {
		driver: ['WebKitWebDriver', '--port'],
		wants: {
			'webkitgtk:browserOptions': {
				binary: '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser',
				args: ['--automation'],
			},
		},
	},
};

/** Has the page say of the next press how long the finger was there, and whether it counted as a press: window.press. */
const watchPress = `
	const press = (window.press = { time: 0, counts: false });
	const once = (kind, work) => document.addEventListener(kind, work, { capture: true, once: true });
	once('touchstart', ({ timeStamp }) => (press.time -= timeStamp));
	once('touchend', ({ timeStamp }) => (press.time += timeStamp));
	once('click', () => (press.counts = true));`;

/** Whether the phone took it for holding, which is no press. It says so after a while, as a press takes a moment. */
const wasHeld = `
	const [say] = arguments;
	setTimeout(() => say(!window.press.counts && window.press.time > 500), 500);`;

/** Switches a simulated iPhone on, with the newest iOS there is, or the newest that starts with these numbers. */
function startPhone(version = '') {
	const list = execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8' });
	const phones = Object.entries(JSON.parse(list).devices).flatMap(([system, devices]) => {
		const [, numbers] = /iOS-([\d-]+)$/.exec(system) ?? [];
		const isAsked = numbers !== undefined && `${numbers}-`.startsWith(version && `${version}-`);
		return isAsked ? devices.filter(({ name }) => name.startsWith('iPhone')).map(({ udid }) => ({ numbers, udid })) : [];
	});
	const [phone] = phones.sort((a, b) => b.numbers.localeCompare(a.numbers, 'en', { numeric: true }));
	if (!phone) throw new Error(`Xcode has no iPhone with iOS ${version}.`);
	const ask = (...args) => execFileSync('xcrun', ['simctl', ...args], { stdio: 'inherit' });
	ask('bootstatus', phone.udid, '-b');
	// Or a new iPhone's Safari shows how it is used, in a bubble that lies on the page and takes the presses there.
	ask('spawn', phone.udid, 'defaults', 'write', '-g', 'com.apple.TipKit.HideAllTips', '-bool', 'YES');
	// The driver waits for Safari only for a while, and its first start on a new phone takes longer.
	ask('launch', phone.udid, 'com.apple.mobilesafari');
	return {
		phone: phone.udid,
		driver: ['safaridriver', '-p'],
		wants: {
			browserName: 'safari',
			platformName: 'iOS',
			'safari:useSimulator': true,
			'safari:deviceUDID': phone.udid,
		},
	};
}

/** Starts one of the browsers. Call `quit()` in the end, whatever happens. */
export async function startBrowser(name, port = 4500 + (process.pid % 400)) {
	const [, version] = /^iphone(?:-(\d+))?$/.exec(name) ?? [];
	const { driver, wants, phone } = name?.startsWith('iphone') ? startPhone(version) : (browsers[name] ?? {});
	if (!driver) throw new Error(`Name a browser: ${Object.keys(browsers).join(', ')}, or iphone.`);
	const [program, flag] = driver;
	const running = spawn(program, flag === '-p' ? [flag, String(port)] : [`${flag}=${port}`], { stdio: 'inherit' });
	let session = '';

	async function call(method, address, body = {}) {
		const answer = await fetch(`http://localhost:${port}${address}`, {
			method,
			headers: { 'Content-Type': 'application/json' },
			body: method === 'POST' ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(300_000),
		});
		const { value } = await answer.json();
		if (!answer.ok) throw new Error(`${value.error}: ${value.message}`);
		return value;
	}
	const post = (address, body) => call('POST', session + address, body);

	/** Tries again and again: a Mac that has just switched an iPhone on takes its time. */
	async function insist(times, work) {
		for (let tries = 1; ; tries += 1)
			try {
				return await work();
			} catch (error) {
				if (tries === times) throw error;
				await pause(500);
			}
	}

	async function quit() {
		if (session) await call('DELETE', session).catch(() => {});
		running.kill();
	}

	try {
		await insist(100, () => call('GET', '/status'));
		const asked = { capabilities: { alwaysMatch: wants } };
		const { sessionId, capabilities } = await insist(4, () => call('POST', '/session', asked));
		session = `/session/${sessionId}`;
		// Which only a hang reaches: on a busy Mac the first page of an iPhone just switched on takes over a minute.
		await post('/timeouts', { script: 240_000, pageLoad: 240_000 });
		return {
			title: `${capabilities.browserName} ${capabilities.browserVersion} on ${capabilities.platformName}`,
			open: (url) => post('/url', { url }),
			run: (script, ...args) => post('/execute/sync', { script, args }),
			/** Runs a script whose last argument is what to call with its result. */
			runLater: (script, ...args) => post('/execute/async', { script, args }),
			async click(selector) {
				const [element] = Object.values(await post('/element', { using: 'css selector', value: selector }));
				const press = () => post(`/element/${element}/click`);
				if (!phone) return press();
				// It takes a place in the window for one on the page: its finger comes down as far above that as the page is
				// scrolled. A script presses there.
				if (await post('/execute/sync', { script: 'return scrollY > 0;', args: [] })) {
					const script = 'document.querySelector(arguments[0]).click();';
					return post('/execute/sync', { script, args: [selector] });
				}
				// A busy Mac may take seconds to lift the simulated iPhone's finger: then it presses again.
				for (let isHeld = true, tries = 0; isHeld && tries < 5; tries += 1) {
					await post('/execute/sync', { script: watchPress, args: [] });
					await press();
					// The finger rests there until the next call.
					await call('DELETE', `${session}/actions`);
					isHeld = await post('/execute/async', { script: wasHeld, args: [] });
				}
			},
			async type(selector, text) {
				const [element] = Object.values(await post('/element', { using: 'css selector', value: selector }));
				if (!phone) return post(`/element/${element}/value`, { text });
				// What the driver types doesn't reach a simulated iPhone's page: a script writes it there.
				const script = `
					const field = document.querySelector(arguments[0]);
					field.value = arguments[1];
					field.dispatchEvent(new Event('input', { bubbles: true }));`;
				return post('/execute/sync', { script, args: [selector, text] });
			},
			/** Waits until a script returns something, and returns that. */
			async waitFor(script, ...args) {
				for (let tries = 0; tries < 200; tries += 1) {
					const value = await post('/execute/sync', { script, args });
					if (value) return value;
					await pause(100);
				}
				throw new Error(`Waited in vain: ${script}`);
			},
			/** Keeps a picture (PNG) of the page, or of all that an iPhone shows: what lies on the page, too. */
			async photograph(file) {
				if (phone) execFileSync('xcrun', ['simctl', 'io', phone, 'screenshot', file], { stdio: 'ignore' });
				else writeFileSync(file, Buffer.from(await call('GET', `${session}/screenshot`), 'base64'));
			},
			quit,
		};
	} catch (error) {
		await quit();
		throw error;
	}
}
