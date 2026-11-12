import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { useTheme, type ThemeChoice } from '@/lib/theme';

const OPTIONS: Array<{ value: ThemeChoice; label: string; Icon: typeof SunIcon }> = [
    { value: 'system', label: 'Follow the system theme', Icon: MonitorIcon },
    { value: 'light', label: 'Light theme', Icon: SunIcon },
    { value: 'dark', label: 'Dark theme', Icon: MoonIcon },
];

/** Three explicit choices: "system" follows the OS, the others are remembered in this browser. */
export function ThemeToggle() {
    const { choice, setChoice } = useTheme();
    return (
        <ToggleGroup type="single" variant="outline" size="sm" value={choice} onValueChange={(value) => value && setChoice(value as ThemeChoice)} aria-label="Theme">
            {OPTIONS.map(({ value, label, Icon }) => (
                <ToggleGroupItem key={value} value={value} aria-label={label} title={label}>
                    <Icon />
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    );
}
