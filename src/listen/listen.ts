// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listening page does (src/pages/listen.astro): the player (player.ts), and the listener's notes, each written
// at a moment of the song and kept in their browser (notes.ts). It shows the song (timeline.ts), with a bubble over the
// pointer for the note that is open or being written there, or else all the notes (list.ts).

import { barsLit, makeNote, makeOffer, NoteList, type NoteActions } from './list';
import { countNotes, keep, Notes, readKept, writeNotes, type Note } from './notes';
import { clone, find, setAttribute, setText } from './page';
import { Player } from './player';
import { clampTime, describeBar, formatExactTime, getBarAt, getSectionAt, parseTime, type Song } from './song';
import { Timeline } from './timeline';

/** What the page shows: the song, where notes are written, or all of them. */
type View = 'song' | 'notes';

/** A note being written: the one with this ID again, or a new one. */
type Draft = Pick<Note, 'at' | 'text' | 'name'> & { id?: string };

const song = JSON.parse(find('#data').textContent ?? '') as Song;
const player = new Player(song);
const timeline = new Timeline(song, player);
const notes = new Notes(song.id);
const keptName = 'phazite-listener';
const keptDraft = `phazite-draft-${song.id}`;

const card = find('#card');
const add = find('#add');
const addLabel = find('span:last-child', add);
const form = find<HTMLFormElement>('#writing');
const timeField = find<HTMLInputElement>('#note-time');
const earlier = find('#time-back');
const later = find('#time-on');
const textField = find<HTMLTextAreaElement>('#note-text');
const nameField = find<HTMLInputElement>('#note-name');

let view: View = 'song';
let open: string | undefined; // the note that is open, by its ID: the one pressed last
let openedAt = 0; // where the song was then, in seconds
let writing: Draft | undefined;
let thrownAway: Draft | undefined; // the draft that was cancelled last, and
let removed: Note | undefined; // the note that was deleted last: both can be had back until another is saved
let goesBackTo: number | undefined; // how far all the notes were scrolled, if the listener came from there to change one
let goesOnAt: number | undefined; // where the song goes on, if it played when the listener began to write
let isCarried = false; // whether the note being written goes along as the listener moves the strip
let speaking: ReturnType<typeof setTimeout> | undefined;

//==============================================================================
// The two views.

function showView(next: View) {
	view = next;
	document.documentElement.dataset.view = view;
	for (const link of document.querySelectorAll<HTMLAnchorElement>('.views a'))
		link.setAttribute('aria-current', String(link.hash === `#${view}`));
	showPlaces();
	if (view === 'notes') {
		showCard();
		list.start();
	} else {
		scrollTo(0, 0);
		// Of the notes only one that the song is at.
		const note = notes.find(open);
		openNote(note && isNear(note.at) ? open : undefined);
		form.scrollIntoView({ block: 'nearest' });
	}
	followSong();
}

/** Goes to the song, where notes are written. The listener goes back once this one is. */
function goToSong() {
	if (view === 'song') return;
	goesBackTo = scrollY;
	history.replaceState(null, '', '#song');
	showView('song');
}

function goBack() {
	if (goesBackTo === undefined) return;
	history.replaceState(null, '', '#notes');
	showView('notes');
	scrollTo(0, goesBackTo);
	goesBackTo = undefined;
}

function readView(): View {
	return location.hash === '#notes' ? 'notes' : 'song';
}

//==============================================================================
// The notes.

const actions: NoteActions = {
	hear(note) {
		player.goTo(note.at);
		// Where it is open already, its button keeps the keyboard.
		if (open === note.id) openedAt = player.seconds;
		else openNote(note.id);
		player.play();
	},
	edit(note) {
		openForm({ id: note.id, at: note.at, text: note.text, name: note.name });
	},
	remove(note) {
		notes.remove(note.id);
		removed = note;
		showNotes();
		find('.offer button', view === 'song' ? card : find('#list')).focus();
		say('Note deleted.');
	},
	putBack(note) {
		notes.put(note);
		removed = undefined;
		showNotes();
		bringTo(note);
	},
};
const list = new NoteList(song, actions);

function showNotes() {
	const all = notes.getAll();
	list.show(all, removed);
	form.hidden = !writing;
	showCard();
	showPlaces();

	find('#count').textContent = all.length > 0 ? String(all.length) : '';
	find('#copy').hidden = all.length === 0;
	find('#text-to-copy').hidden = true;
	find('#how').hidden = all.length > 0;
	find('#kept').hidden = all.length === 0;
	find('#kept span').textContent = notes.areKept
		? 'Your notes are only in this browser.'
		: 'Your notes are gone once this page closes.';
	followSong();
}

/** Opens a note, or none: on the card over the pointer, and among the others. */
function openNote(id: string | undefined) {
	open = id;
	openedAt = player.seconds;
	list.setOpen(id);
	showCard();
}

/** Shows on the card what is open, or was until it was deleted, or else what was cancelled, unless a note is written. */
function showCard() {
	const isSong = view === 'song';
	const note = isSong ? notes.find(open) : undefined;
	const gone = isSong && removed?.id === open ? removed : undefined;
	card.hidden = writing !== undefined || !(note ?? gone ?? thrownAway);
	if (card.hidden) return card.replaceChildren();

	const close = clone('#close');
	close.addEventListener('click', () => {
		if (!note && !gone) thrownAway = undefined;
		openNote(isSong ? undefined : open);
		// Where the space bar goes on playing and stopping the song.
		find('#play').focus();
	});
	if (note) card.replaceChildren(makeNote(note, song, actions), close);
	else if (gone) card.replaceChildren(makeOffer('Note deleted.', () => actions.putBack(gone)), close);
	else card.replaceChildren(makeOffer(describeThrownAway(), haveBack), close);
	if (isSong) card.scrollIntoView({ block: 'nearest' });
}

/** Opens a note, and has the keyboard go on from there, or from a part of it. */
function bringTo(note: Note, part?: string) {
	openNote(note.id);
	if (view === 'notes') list.reveal(note);
	const element = view === 'song' ? card : list.findRow(note.id);
	(element && part ? find(part, element) : element)?.focus({ preventScroll: true });
}

/** Has everything that shows a note go along with the song. */
function followSong() {
	list.follow(player.seconds);
	// The card goes once the song has gone on for as long as a note stays lit.
	if (view === 'song' && open && !isNear(openedAt)) openNote(undefined);

	const note = notes.find(open);
	card.classList.toggle('there', view === 'song' && note !== undefined && isAtPointer(note));
	const isThere = writing !== undefined && isAtPointer(writing);
	form.classList.toggle('there', isThere);
	setText(addLabel, writing ? 'Move note here' : 'Add note');
	setAttribute(add, 'aria-disabled', String(isThere));
}

/** Whether the song is so close to a moment that what is there is of interest. */
function isNear(at: number) {
	return Math.abs(getBarAt(song, player.seconds) - getBarAt(song, at)) < barsLit;
}

/** Whether a note is right where the song waits. */
function isAtPointer({ at }: Pick<Note, 'at'>) {
	return !player.isPlaying && formatExactTime(clampTime(song, player.seconds)) === formatExactTime(at);
}

/** Marks the song where the notes are that show, and, with a ring, where the one being written goes. */
function showPlaces() {
	if (view === 'notes') timeline.setMarks(list.shown);
	else timeline.setMarks(notes.getAll().filter((note) => note.id !== writing?.id), writing?.at);
	if (!writing) return;
	const bar = getBarAt(song, writing.at);
	find('#note-bar').textContent = `Bar ${bar}`;
	find('#note-section').textContent = getSectionAt(song, bar)?.name ?? '';
}

/** A moment in words: "0:31.48, Bar 17, Drop". */
function describe(at: number) {
	return `${formatExactTime(at)}, ${describeBar(song, getBarAt(song, at))}`;
}

//==============================================================================
// Writing one.

/** Opens the form for a note, unless another is still being written: that one comes first. */
function openForm(draft: Draft) {
	goToSong();
	if (isWritten()) textField.focus();
	else write(draft);
}

/** Shows the form for a note, and the song at its moment. */
function write(draft: Draft) {
	holdSong();
	writing = { ...draft, at: clampTime(song, draft.at) };
	player.goTo(writing.at);
	timeField.value = formatExactTime(writing.at);
	textField.value = draft.text;
	nameField.value = draft.name;
	keepDraft();
	showNotes();
	textField.focus();
	form.scrollIntoView({ block: 'nearest' });
}

/** Has the song wait while a note is written. It goes on after, where it was. */
function holdSong() {
	const { isPlaying } = player;
	player.pause();
	if (isPlaying) goesOnAt = player.seconds;
}

/** Whether the form holds something its listener wrote and hasn't saved. */
function isWritten() {
	if (!writing) return false;
	const text = writing.text.trim();
	const name = writing.name.trim();
	const before = notes.find(writing.id);
	if (!before) return text !== '';
	// Times are alike if they are written alike: a tenth on and a tenth back may differ by a rounding error.
	const isMoved = formatExactTime(writing.at) !== formatExactTime(clampTime(song, before.at));
	return isMoved || text !== before.text || name !== before.name;
}

/** Keeps the form as it is, in case the page closes. */
function keepDraft() {
	if (writing) {
		writing.text = textField.value;
		writing.name = nameField.value;
	}
	keep(keptDraft, isWritten() ? writing : undefined);
}

/** Moves the note to a moment, and the song with it, to hear the place. */
function moveNote(at: number) {
	placeNote(at);
	player.goTo(at);
}

function placeNote(at: number) {
	if (!writing) return;
	writing.at = at;
	timeField.value = formatExactTime(at);
	selectTime();
	keepDraft();
	showPlaces();
	// The slider says the place itself, if the keyboard is there.
	if (!document.activeElement?.matches('#place')) say(describe(at));
}

/** Moves the note to the time typed. Text that isn't one gives way to the time it has. */
function takeTime(move = moveNote) {
	if (!writing || !isTyped()) return;
	const typed = parseTime(timeField.value);
	if (typed === undefined) timeField.value = formatExactTime(writing.at);
	else move(clampTime(song, typed));
}

/** Whether the field has another time than the note: one still being typed. */
function isTyped() {
	return writing !== undefined && timeField.value !== formatExactTime(writing.at);
}

/** Selects the time, to type another over it, if the keyboard is there. */
function selectTime() {
	if (document.activeElement === timeField && !isTyped()) timeField.select();
}

/** Moves the note this many seconds on. */
function step(seconds: number) {
	takeTime();
	if (writing) moveNote(clampTime(song, writing.at + seconds));
}

function describeThrownAway() {
	const changed = notes.find(thrownAway?.id);
	return changed
		? `Change to the note at ${formatExactTime(changed.at)} not saved.`
		: `Note at ${formatExactTime(thrownAway?.at ?? 0)} not saved.`;
}

function haveBack() {
	const draft = thrownAway;
	if (!draft) return;
	thrownAway = undefined;
	goToSong();
	write(draft);
}

function save() {
	takeTime();
	const text = textField.value.trim();
	if (!writing || !text) {
		textField.focus();
		return;
	}
	const before = notes.find(writing.id);
	const note: Note = {
		id: writing.id ?? makeID(),
		at: writing.at,
		text,
		name: nameField.value.trim(),
		version: before?.version ?? song.version.name,
		made: before?.made ?? Date.now(),
	};
	notes.put(note);
	removed = undefined;
	thrownAway = undefined;
	keep(keptName, note.name);
	stopWriting();
	bringTo(note);
	say(`Note saved at ${formatExactTime(note.at)}.`);
}

function cancel() {
	takeTime();
	const note = notes.find(writing?.id);
	const isLost = isWritten();
	if (isLost) thrownAway = writing;
	stopWriting();
	if (isLost) {
		openNote(undefined);
		find('button', card).focus();
		say(describeThrownAway());
	} else if (note) bringTo(note, '.edit');
	else add.focus();
}

function stopWriting() {
	writing = undefined;
	keepDraft();
	showNotes();
	if (goesOnAt !== undefined) {
		player.goTo(goesOnAt);
		player.play();
	}
	goBack();
}

add.addEventListener('click', () => {
	if (writing && isAtPointer(writing)) return;
	// First, so that the note is right where the song waits.
	holdSong();
	if (writing) moveNote(clampTime(song, player.seconds));
	else write({ at: player.seconds, text: '', name: readKept<string>(keptName) ?? '' });
});
form.addEventListener('submit', (event) => {
	event.preventDefault();
	save();
});
form.addEventListener('keydown', (event) => {
	if (event.isComposing) return;
	if (event.key === 'Escape') cancel();
	else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) save();
});
form.addEventListener('input', keepDraft);
// After the press that comes to it, which in WebKit puts the caret there last.
timeField.addEventListener('focus', () => setTimeout(selectTime));
timeField.addEventListener('change', () => takeTime());
// One still being typed when the page goes is kept with the rest.
document.addEventListener('visibilitychange', () => takeTime());
timeField.addEventListener('keydown', (event) => {
	if (event.key === 'ArrowUp') step(0.1);
	else if (event.key === 'ArrowDown') step(-0.1);
	else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
		takeTime();
		textField.focus();
	} else return;
	event.preventDefault();
});
whileHeld(earlier, () => step(-0.1));
whileHeld(later, () => step(0.1));
// Pressed, these leave the keyboard where it is, so that a listener can go on writing.
for (const button of [earlier, later, add])
	button.addEventListener('mousedown', (event) => event.preventDefault());
find('#cancel').addEventListener('click', cancel);

//==============================================================================
// Sending them.

find('#copy').addEventListener('click', async () => {
	const { shown } = list;
	const text = writeNotes(song, shown);
	try {
		await navigator.clipboard.writeText(text);
		const label = find('#copy span:last-child');
		label.textContent = 'Copied';
		setTimeout(() => (label.textContent = 'Copy notes'), 2000);
		say(`${countNotes(shown.length)} copied.`);
	} catch {
		// The browser wouldn't: the listener can, from here.
		const field = find<HTMLTextAreaElement>('#text-to-copy');
		field.value = text;
		field.hidden = false;
		field.focus();
		field.select();
	}
});

//==============================================================================

/** Has a button do what it does with a press, and over and over while it is held. */
function whileHeld(button: HTMLElement, act: () => void) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let hasActed = false;
	const again = () => {
		if (button.offsetParent === null) return;
		act();
		hasActed = true;
		timer = setTimeout(again, 60);
	};
	const letGo = () => clearTimeout(timer);
	button.addEventListener('pointerdown', (event) => {
		// A second finger's press, say, takes over from the first's.
		letGo();
		hasActed = false;
		if (event.button === 0) timer = setTimeout(again, 400);
	});
	button.addEventListener('pointerleave', letGo);
	// Anywhere: the form may have moved from under the pointer, with another tab's note.
	for (const event of ['pointerup', 'pointercancel'] as const) window.addEventListener(event, letGo);
	button.addEventListener('click', (event) => {
		// A hold ends with a click too, which does nothing more. One with the keyboard ends none.
		if (!hasActed || event.detail === 0) act();
	});
}

/** Has a screen reader say something, once nothing else is to be said right after it, as when a button is held. */
function say(text: string) {
	clearTimeout(speaking);
	speaking = setTimeout(() => (find('#message').textContent = text), 200);
}

function makeID() {
	return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

player.onMove = () => {
	if (isCarried) placeNote(player.seconds);
	isCarried &&= player.isHeld;
	timeline.show();
	followSong();
};
player.onPlay = () => (goesOnAt = undefined);
// The note being written goes along with the strip, to be put in its exact place, unless the pointer was elsewhere.
timeline.onTake = (way) => {
	// Out of the way.
	if (view === 'song') openNote(undefined);
	// The song goes where the hand has it, not where the time was typed.
	takeTime(placeNote);
	isCarried = way === 'along' && writing !== undefined && isAtPointer(writing);
};
timeline.onPick = (id) => {
	const note = notes.find(id);
	if (!note) return;
	player.goTo(note.at);
	if (!writing) openNote(id);
};
// Escape closes a note, but not what was written and can be had back.
document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && view === 'song' && !form.contains(event.target as Node)) openNote(undefined);
});
list.onFilter = showPlaces;
window.addEventListener('hashchange', () => {
	goesBackTo = undefined;
	showView(readView());
});
window.addEventListener('storage', (event) => {
	if (event.key !== notes.keptAs) return;
	notes.read();
	showNotes();
});

const kept = readKept<Draft>(keptDraft);
if (typeof kept?.text === 'string' && typeof kept.name === 'string' && Number.isFinite(kept.at)) write(kept);
else showNotes();
showView(readView());
