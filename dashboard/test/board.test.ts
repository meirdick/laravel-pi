// Run with `npm test`. Node runs this file as TypeScript with no build step.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardFor } from '../src/lib/board.ts';

const cases: [string, string, string, string][] = [
    ['Raspberry Pi Zero 2 W Rev 1.0', 'zero', 'Pi Zero 2 W', 'RP3A0'],
    ['Raspberry Pi Zero W Rev 1.1', 'zero', 'Pi Zero W', 'BCM2835'],
    ['Raspberry Pi Zero Rev 1.3', 'zero', 'Pi Zero', 'BCM2835'],
    ['Raspberry Pi Model B Plus Rev 1.2', 'full', 'Pi 1 Model B+', 'BCM2835'],
    ['Raspberry Pi 2 Model B Rev 1.1', 'full', 'Pi 2 Model B', 'BCM2836'],
    ['Raspberry Pi 2 Model B Rev 1.2', 'full', 'Pi 2 Model B', 'BCM2837'],
    ['Raspberry Pi 3 Model B Rev 1.2', 'full', 'Pi 3 Model B', 'BCM2837'],
    ['Raspberry Pi 3 Model B Plus Rev 1.3', 'full', 'Pi 3 Model B+', 'BCM2837'],
    ['Raspberry Pi 4 Model B Rev 1.4', 'full', 'Pi 4 Model B', 'BCM2711'],
    ['Raspberry Pi 400 Rev 1.0', 'full', 'Pi 400', 'BCM2711'],
    ['Raspberry Pi Compute Module 4 Rev 1.0', 'full', 'Compute Module 4', 'BCM2711'],
    ['Raspberry Pi Compute Module 3 Plus Rev 1.0', 'full', 'Compute Module 3+', 'BCM2837'],
    ['Raspberry Pi 5 Model B Rev 1.0', 'pi5', 'Pi 5', 'BCM2712'],
    ['Raspberry Pi 500 Rev 1.0', 'full', 'Pi 500', 'BCM2712'],
    ['Raspberry Pi Compute Module 5 Rev 1.0', 'full', 'Compute Module 5', 'BCM2712'],
];

for (const [model, shape, name, chip] of cases) {
    test(model, () => {
        assert.deepEqual(boardFor(model), { shape, name, chip });
    });
}

test('a trailing NUL byte is ignored', () => {
    assert.equal(boardFor('Raspberry Pi 4 Model B Rev 1.4\0').name, 'Pi 4 Model B');
});

test('a host that is not a Pi gets a simulated Zero 2 W', () => {
    for (const model of ['Development Host (linux)', '']) {
        const board = boardFor(model);
        assert.equal(board.shape, 'zero');
        assert.equal(board.chip, 'RP3A0');
        assert.match(board.name, /simulated/);
    }
});

test('a real Pi model the list does not know is still a real board', () => {
    const board = boardFor('Raspberry Pi 7 Model Z Rev 1.0');
    assert.equal(board.shape, 'full');
    assert.equal(board.name, 'Pi 7 Model Z');
});
