/** Shown when no parts are declared. */
export default function DeclareHint({ className = '' }: { className?: string }) {
    return (
        <div className={className}>
            <h2 className="text-base font-semibold text-white">Declare your parts in src/hardware.rs</h2>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                Name each part and its GPIO pin. The dashboard then draws it, shows its state, and gives you a button
                for it.
            </p>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-zinc-950 px-3 py-2 text-[12px] leading-relaxed text-zinc-300 ring-1 ring-zinc-800">
                <code>{`// src/hardware.rs\npins.led("led", 17);\npins.button("button", 27);`}</code>
            </pre>
        </div>
    );
}
