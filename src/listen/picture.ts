// SPDX-License-Identifier: AGPL-3.0-or-later
// A picture of the listening page that a script draws: a canvas as sharp as the screen, drawn on in the page's pixels.

export class Picture {
	readonly context: CanvasRenderingContext2D;
	width = 0;
	height = 0;
	private scale = 1;
	private isStale = true;

	/** Calls draw whenever the picture has to be drawn anew: once it has its size, and with each other one. */
	constructor(
		readonly canvas: HTMLCanvasElement,
		draw: () => void
	) {
		this.context = canvas.getContext('2d') as CanvasRenderingContext2D;
		const drawAnew = () => {
			this.isStale = true;
			draw();
		};
		new ResizeObserver(() => {
			this.width = canvas.clientWidth;
			this.height = canvas.clientHeight;
			drawAnew();
		}).observe(canvas);
		// A phone may have thrown the picture away while the page was out of sight.
		canvas.addEventListener('contextrestored', drawAnew);
		// A window may be as large on another screen, but that one sharper.
		const followScreen = () => {
			const screen = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
			screen.addEventListener('change', () => (drawAnew(), followScreen()), { once: true });
		};
		followScreen();
	}

	/** Empties the picture, to draw it anew. Says whether there is one: some windows have no room for it. */
	begin() {
		const { canvas, context, width, height } = this;
		if (this.isStale || this.scale !== devicePixelRatio) {
			this.isStale = false;
			this.scale = devicePixelRatio;
			canvas.width = Math.round(width * this.scale);
			canvas.height = Math.round(height * this.scale);
			context.scale(this.scale, this.scale);
		} else context.clearRect(0, 0, width, height);
		return width > 0;
	}

	/** The nearest place on the screen's own pixels: what is drawn there is sharp. */
	snap(x: number) {
		return Math.round(x * this.scale) / this.scale;
	}

	/** Adds a box with round corners to the path. */
	addBox(x: number, y: number, width: number, height: number, radius: number) {
		const { context } = this;
		// Safari before 16 has only square ones.
		if (context.roundRect) context.roundRect(x, y, width, height, radius);
		else context.rect(x, y, width, height);
	}

	/** Adds an upright line to the path, from its left edge, as far up from the middle as down. */
	addLine(x: number, middle: number, thick: number, reach: number) {
		this.addBox(x, middle - reach, thick, 2 * reach, thick / 2);
	}

	/** Draws a dot, in the colour the context has. */
	drawDot(x: number, y: number, radius: number) {
		const { context } = this;
		context.beginPath();
		context.arc(x, y, radius, 0, 2 * Math.PI);
		context.fill();
	}
}
