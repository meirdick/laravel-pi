/**
 * Which board to draw, from the model string in /proc/device-tree/model.
 *
 * Three shapes are drawn:
 * - `zero`: the 65 x 30 mm Zero boards.
 * - `full`: the 85 x 56 mm boards with the Pi 4 port layout.
 * - `pi5`: the 85 x 56 mm Pi 5, with the RP1 chip and the PCIe connector.
 *
 * To keep this simple, boards that have no shape of their own get `full` with
 * their real name and chip. These are the Pi 400 and Pi 500 keyboards, the
 * Compute Modules, and the 65 mm Model A+ boards. A Pi 1 or Pi 3 also gets the
 * Pi 4 port layout.
 *
 * A model that is not a Raspberry Pi (a laptop that uses the mock driver) gets
 * a simulated Pi Zero 2 W.
 */

export type BoardShape = 'zero' | 'full' | 'pi5';

export interface BoardInfo {
    shape: BoardShape;
    /** Short name, such as "Pi 4 Model B". */
    name: string;
    /** The SoC, such as "BCM2711". */
    chip: string;
}

export const SIMULATED_BOARD: BoardInfo = { shape: 'zero', name: 'Pi Zero 2 W (simulated)', chip: 'RP3A0' };

const PREFIX = 'Raspberry Pi ';

export function boardFor(model: string): BoardInfo {
    // The device tree string can end with a NUL byte.
    const clean = model.replace(/\0/g, '').trim();
    if (!clean.startsWith(PREFIX)) return SIMULATED_BOARD;

    const rev = /\s+Rev\s+([\d.]+)$/.exec(clean);
    const rest = clean
        .slice(PREFIX.length, rev ? rev.index : undefined)
        .replace(/\s+Plus$/, '+')
        .trim();

    // Zero boards: "Zero", "Zero W", "Zero 2 W".
    if (rest.startsWith('Zero')) {
        return { shape: 'zero', name: `Pi ${rest}`, chip: rest.startsWith('Zero 2') ? 'RP3A0' : 'BCM2835' };
    }

    // Compute Modules: "Compute Module", "Compute Module 3+", "Compute Module 4S".
    const cm = /^Compute Module\s*(\d)?/.exec(rest);
    if (cm) {
        const chip = { '3': 'BCM2837', '4': 'BCM2711', '5': 'BCM2712' }[cm[1] ?? ''] ?? 'BCM2835';
        return { shape: 'full', name: rest, chip };
    }

    // Pi 1: "Model B+", "Model A+", "Model B".
    if (rest.startsWith('Model')) {
        return { shape: 'full', name: `Pi 1 ${rest}`, chip: 'BCM2835' };
    }

    const series = /^(\d+)\b/.exec(rest)?.[1];
    switch (series) {
        case '5':
            return { shape: 'pi5', name: 'Pi 5', chip: 'BCM2712' };
        case '500':
            return { shape: 'full', name: `Pi ${rest}`, chip: 'BCM2712' };
        case '4':
        case '400':
            return { shape: 'full', name: `Pi ${rest}`, chip: 'BCM2711' };
        case '3':
            return { shape: 'full', name: `Pi ${rest}`, chip: 'BCM2837' };
        case '2':
            // The Pi 2 v1.2 uses the BCM2837 of the Pi 3.
            return { shape: 'full', name: `Pi ${rest}`, chip: rev?.[1] === '1.2' ? 'BCM2837' : 'BCM2836' };
        default:
            // A real Pi this list does not know yet: draw a full-size board with its real name.
            return { shape: 'full', name: `Pi ${rest}`, chip: 'SoC' };
    }
}
