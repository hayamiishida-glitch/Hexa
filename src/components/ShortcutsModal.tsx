import React from 'react';
import { Keyboard, X } from 'lucide-react';

interface ShortcutsModalProps {
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  label: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Transport & Playback',
    items: [
      { keys: ['Space'], label: 'Play / Pause from current playhead' },
      { keys: ['Enter'], label: 'Stop & Return to Start' },
      { keys: ['R'], label: 'Toggle Recording' },
      { keys: ['L'], label: 'Toggle Loop Region' },
      { keys: ['M'], label: 'Toggle Metronome Click' },
      { keys: ['Shift', 'M'], label: 'Mute Selected Track' },
      { keys: ['Shift', 'S'], label: 'Solo Selected Track' },
    ],
  },
  {
    title: 'Navigation & View',
    items: [
      { keys: ['Ctrl', 'Scroll'], label: 'Zoom In / Out Smoothly' },
      { keys: ['Alt', 'Scroll'], label: 'Pan Project Horizontally' },
      { keys: ['Middle Drag'], label: 'Hand Tool Pan (2D Scroll)' },
      { keys: ['Tab'], label: 'Toggle Studio Bar Mixer' },
      { keys: ['Shift', '?'], label: 'Show Keyboard Shortcuts' },
      { keys: ['Ctrl', 'S'], label: 'Quick Save Project' },
    ],
  },
  {
    title: 'Clip & MIDI Editing',
    items: [
      { keys: ['Ctrl', 'A'], label: 'Select All Clips on Timeline' },
      { keys: ['Ctrl', 'Click'], label: 'Multi-Select Tracks / Notes' },
      { keys: ['Ctrl', 'X'], label: 'Cut Selected Clip(s) or Notes' },
      { keys: ['Ctrl', 'C'], label: 'Copy Selected Clip(s) or Notes' },
      { keys: ['Ctrl', 'V'], label: 'Paste Clip(s) or Notes at Playhead' },
      { keys: ['Ctrl', 'U'], label: 'Quantize Selected MIDI Notes or Clips' },
      { keys: ['Ctrl', 'D'], label: 'Duplicate Selected Clip or Track' },
      { keys: ['Ctrl', 'Z'], label: 'Undo Last Edit' },
      { keys: ['Ctrl', 'Shift', 'Z'], label: 'Redo Edit' },
      { keys: ['Alt', 'Drag'], label: 'Drag Clips / Notes Freely (Bypass Snap)' },
      { keys: ['Del'], label: 'Delete Selected Clip(s) or Notes' },
    ],
  },
  {
    title: 'Computer MIDI Keyboard & Tools',
    items: [
      { keys: ['A – L'], label: 'Play White Keys (C4 – E5)' },
      { keys: ['W E T Y U O P'], label: 'Play Sharp / Black Keys' },
      { keys: ['1 / 2'], label: 'Octave Down / Up' },
      { keys: ['Right-Click Knob'], label: 'Add Parameter to Track Automation' },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ onClose }) => {
  return (
    <div
      className="fixed inset-0 z-[150] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.58)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[86vh]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-4 py-3 border-b shrink-0"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-elevated)',
          }}
        >
          <div className="flex items-center gap-2">
            <Keyboard size={15} style={{ color: 'var(--accent)' }} />
            <h2 className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              Keyboard &amp; Mouse Shortcuts
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="Close shortcuts"
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4">
          {SHORTCUT_GROUPS.map((group) => (
            <div
              key={group.title}
              className="rounded-lg border p-3 space-y-2"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div
                className="text-[10.5px] font-semibold uppercase tracking-[0.08em] pb-1.5 border-b"
                style={{
                  color: 'var(--accent)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {group.title}
              </div>
              <div className="space-y-1.5">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-2 text-[11.5px]"
                  >
                    <span style={{ color: 'var(--text-secondary)' }}>{item.label}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k, idx) => (
                        <React.Fragment key={k}>
                          {idx > 0 && (
                            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              +
                            </span>
                          )}
                          <kbd
                            className="px-1.5 py-0.5 rounded border font-mono text-[10px] font-medium"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            {k}
                          </kbd>
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between px-4 py-2.5 border-t text-[11px] shrink-0"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-muted)',
          }}
        >
          <span>On macOS, Cmd can be used instead of Ctrl.</span>
          <button
            onClick={onClose}
            className="px-3.5 py-1 rounded-md text-[11.5px] font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};
