import { describe, expect, it } from 'vitest';
import { parseExtraHosts } from './extra-hosts';

describe('parseExtraHosts', () => {
    it('the default reaches the machine running Docker', () => {
        expect(parseExtraHosts('host.docker.internal:host-gateway')).toEqual(['host.docker.internal:host-gateway']);
    });
    it('several entries, with spaces, an explicit ip and a repeated one', () => {
        expect(parseExtraHosts(' host.docker.internal:host-gateway , nas:192.168.1.20 ,nas:192.168.1.20, v6:fd00::5')).toEqual(['host.docker.internal:host-gateway', 'nas:192.168.1.20', 'v6:fd00::5']);
    });
    it('empty means workers cannot reach the host', () => {
        expect(parseExtraHosts('')).toEqual([]);
        expect(parseExtraHosts('  ,  ')).toEqual([]);
    });
    it('drops anything that is not name:ip instead of passing it on', () => {
        expect(parseExtraHosts('nocolon, :1.2.3.4, bad name:1.2.3.4, a:b, host:host-gateway;rm -rf /, x:--privileged')).toEqual([]);
    });
});
