// Run with `npm test`. Node runs this file as TypeScript with no build step.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    analyzeDiagram,
    compareWiring,
    parseDiagram,
    sameDiagram,
    wirePoints,
    type Diagram,
} from '../src/lib/diagram.ts';

// A half breadboard with an LED plugged in: cathode in 10t.c, anode in 11t.c
// (the LED's legs are 10 px apart, the holes 9.6 px).
function ledOnBreadboard(connections: Diagram['connections']): Diagram {
    return {
        version: 1,
        parts: [
            { id: 'pi', type: 'board-raspberry-pi', left: 0, top: 300, rotate: 0, attrs: {} },
            { id: 'bb1', type: 'wokwi-breadboard-half', left: 0, top: 0, rotate: 0, attrs: {} },
            { id: 'led1', type: 'wokwi-led', left: 90.6, top: 15.6, rotate: 0, attrs: { color: 'red' } },
            { id: 'r1', type: 'wokwi-resistor', left: 400, top: 0, rotate: 0, attrs: { value: '330' } },
        ],
        connections,
    };
}

test('a wire follows the moves from each end and joins them', () => {
    const points = wirePoints({ x: 0, y: 0 }, { x: 10, y: 20 }, ['v5', '*', 'h-3']);
    assert.deepEqual(points, [
        { x: 0, y: 0 },
        { x: 0, y: 5 },
        { x: 7, y: 5 },
        { x: 7, y: 20 },
        { x: 10, y: 20 },
    ]);
});

test('an LED in a breadboard strip, through a resistor, is on that GPIO pin', () => {
    const { parts, problems, code } = analyzeDiagram(
        ledOnBreadboard([
            ['bb1:11t.a', 'r1:1', 'green', []],
            ['r1:2', 'pi:GPIO17', 'orange', []],
            ['bb1:10t.e', 'pi:GND.3', 'black', []],
        ]),
    );
    assert.equal(parts.length, 1);
    assert.equal(parts[0].bcm, 17);
    assert.equal(parts[0].line, 'pins.led("led1", 17);');
    assert.deepEqual(problems, []);
    assert.match(code, /LED \+ 330 Ω resistor: GPIO 17 \(pin 11\) to GND/);
});

test('an LED without a resistor gets a warning', () => {
    const { parts, problems } = analyzeDiagram(
        ledOnBreadboard([
            ['bb1:11t.a', 'pi:11', 'orange', []],
            ['bb1:10t.e', 'pi:GND', 'black', []],
        ]),
    );
    assert.equal(parts[0].bcm, 17, 'physical pin 11 is GPIO 17');
    assert.deepEqual(
        problems.map((p) => p.level),
        ['warning'],
    );
    assert.match(problems[0].message, /resistor/);
});

test('a GPIO pin wired to 5 V is an error', () => {
    const { problems } = analyzeDiagram(
        ledOnBreadboard([
            ['bb1:11t.a', 'pi:GPIO17', 'orange', []],
            ['bb1:11t.b', 'pi:5V', 'red', []],
        ]),
    );
    assert.ok(problems.some((p) => p.level === 'error' && /GPIO 17 is wired to 5 V/.test(p.message)));
});

test('a button to 3.3 V is active high, the other half of the breadboard is a different strip', () => {
    const diagram: Diagram = {
        version: 1,
        parts: [
            { id: 'pi', type: 'board-raspberry-pi', left: 0, top: 300, rotate: 0, attrs: {} },
            { id: 'bb1', type: 'wokwi-breadboard-half', left: 0, top: 0, rotate: 0, attrs: {} },
            { id: 'Door Bell', type: 'wokwi-pushbutton', left: 500, top: 0, rotate: 0, attrs: {} },
        ],
        connections: [
            ['Door Bell:1.l', 'pi:GPIO27', 'blue', []],
            ['Door Bell:2.r', 'bb1:5t.a', 'red', []],
            // 5b is not 5t: this 3.3 V does not reach the button.
            ['bb1:5b.f', 'pi:3V3', 'red', []],
        ],
    };
    const first = analyzeDiagram(diagram);
    assert.equal(first.parts[0].line, 'pins.button("door_bell", 27);');
    assert.ok(first.problems.some((p) => /other side of the button to GND/.test(p.message)));

    diagram.connections.push(['bb1:5t.e', 'pi:3V3', 'red', []]);
    assert.equal(analyzeDiagram(diagram).parts[0].line, 'pins.button("door_bell", 27).active_high();');
});

test('bad files give a message for people', () => {
    assert.deepEqual(parseDiagram('{nope'), {
        ok: false,
        error: 'This file is not JSON. Use a diagram.json from Wokwi or the wiring editor.',
    });
    const dup = parseDiagram({ parts: [{ id: 'a', type: 'wokwi-led' }, { id: 'a', type: 'wokwi-led' }] });
    assert.equal(dup.ok, false);
});

test('the diagram is compared with the parts in src/hardware.rs', () => {
    const { parts } = analyzeDiagram(
        ledOnBreadboard([
            ['bb1:11t.a', 'r1:1', 'green', []],
            ['r1:2', 'pi:GPIO22', 'orange', []],
            ['bb1:10t.e', 'pi:GND.3', 'black', []],
        ]),
    );
    const matches = compareWiring(parts, [
        { name: 'led1', kind: 'led', pins: [17] },
        { name: 'button', kind: 'button', pins: [27] },
    ]);
    assert.deepEqual(
        matches.map((m) => [m.name, m.status]),
        [
            ['led1', 'different'],
            ['button', 'only-code'],
        ],
    );
});

test('two diagrams are the same when their parts and wires are, whoever made them', () => {
    const base = ledOnBreadboard([['bb1:11t.a', 'pi:GPIO17', 'orange', []]]);
    assert.ok(sameDiagram(base, { ...base, author: 'Ada', editor: 'wokwi' }));
    const moved = { ...base, parts: base.parts.map((p) => (p.id === 'led1' ? { ...p, left: p.left + 9.6 } : p)) };
    assert.ok(!sameDiagram(base, moved));
    const recolored: Diagram = { ...base, connections: [['bb1:11t.a', 'pi:GPIO17', 'blue', []]] };
    assert.ok(!sameDiagram(base, recolored));
});
