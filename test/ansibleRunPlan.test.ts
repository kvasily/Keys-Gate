import { describe, expect, it } from 'vitest';
import {
  bashrcLines, bashrcRemoveLines, envPointsAt, inlineHosts, joinPath, parseProbe, probeLine, setupLines, tildeFolder,
} from '../extensions/ansible/src/controlNode';
import type { Inventory } from '../extensions/ansible/src/inventory';
import { adhocPlan, bashrcValue, knownKey, playbookPlan, writeInventoryPlan } from '../extensions/ansible/src/runPlan';
import type { PanelState } from '../extensions/ansible/src/state';

const inv: Inventory = {
  groups: [
    { name: 'web', hosts: [{ name: 'web01', user: 'ops' }, { name: 'web02', address: '10.0.0.2', port: 2222, user: 'ops' }], vars: '' },
    { name: 'db', hosts: [{ name: 'db01', user: 'dba' }], vars: '' },
  ],
};

function state(over: Partial<PanelState> = {}): PanelState {
  return {
    inv, books: [], current: '', folder: '~/ansible',
    run: { inventory: 'inventory.ini', check: false, diff: false, verbosity: 0 },
    invMode: 'write',
    adhoc: { pattern: 'all', module: 'setup', args: '', become: false, askBecome: false, check: false },
    known: {}, confirm: true, ...over,
  };
}

describe('Ansible: looking at the control node', () => {
  it('reads the folder check, ignoring the echo of the line itself', () => {
    const line = probeLine('inventory.ini');
    expect(line).not.toMatch(/KGDIR|KGEND/);
    const out = `${line}\r\n\x1b[0mKGDIR=/home/kim/lab\r\nKGHOME=/home/kim\r\nKGINV=\r\nKGENV=\r\nKGBRC=0\r\nKGANS=/usr/bin/ansible\r\nsite.yml\r\nroles/\r\nKGEND\r\nkim@cn:~/lab$ `;
    expect(parseProbe(out.slice(0, 80))).toBeNull();
    expect(parseProbe(out)).toEqual({
      dir: '/home/kim/lab', home: '/home/kim', hasInventory: false, envInventory: '', bashrcBlock: false, ansible: '/usr/bin/ansible', files: ['site.yml', 'roles/'],
    });
    expect(parseProbe('KGDIR=/x\nKGHOME=/h\nKGINV=y\nKGENV=/x/inventory.ini\nKGBRC=1\nKGANS=\nKGEND\n')).toMatchObject({ hasInventory: true, bashrcBlock: true, ansible: '', files: [] });
  });

  it('turns paths around the home folder', () => {
    expect(tildeFolder('/home/kim/lab', '/home/kim')).toBe('~/lab');
    expect(tildeFolder('/home/kim', '/home/kim/')).toBe('~');
    expect(tildeFolder('/srv/ansible', '/home/kim')).toBe('/srv/ansible');
    expect(joinPath('~/lab/', 'inventory.ini')).toBe('~/lab/inventory.ini');
    expect(joinPath('~/lab', 'inventory.ini', '/home/kim')).toBe('/home/kim/lab/inventory.ini');
    expect(joinPath('/', 'x.yml')).toBe('/x.yml');
    expect(envPointsAt('/home/kim/lab/inventory.ini', '~/lab', 'inventory.ini', '/home/kim')).toBe(true);
    expect(envPointsAt('', '~/lab', 'inventory.ini', '/home/kim')).toBe(false);
  });

  it('writes and removes the ~/.bashrc lines', () => {
    const lines = bashrcLines('~/my lab', 'inventory.ini');
    expect(lines[0]).toBe("touch ~/.bashrc && sed -i.kgbak '/^# >>> keysgate ansible/,/^# <<< keysgate ansible/d' ~/.bashrc");
    expect(lines).toContain("export ANSIBLE_INVENTORY=~/'my lab/inventory.ini'");
    expect(lines.at(-1)).toBe("export ANSIBLE_INVENTORY=~/'my lab/inventory.ini'");
    expect(lines.join('\n')).not.toMatch(/!/);
    expect(bashrcRemoveLines()[0]).toMatch(/unset ANSIBLE_INVENTORY$/);
  });

  it('lists hosts on the command line', () => {
    expect(inlineHosts(inv)).toEqual({ list: 'web01,10.0.0.2:2222,db01,', user: undefined, mixedUsers: true, count: 3 });
    expect(inlineHosts(inv, 'web')).toEqual({ list: 'web01,10.0.0.2:2222,', user: 'ops', mixedUsers: false, count: 2 });
    expect(inlineHosts(inv, 'db01').list).toBe('db01,');
    expect(inlineHosts(inv, 'new.example.com').list).toBe('new.example.com,');
  });

  it('leaves out the setup lines that are not needed', () => {
    const f = [{ file: 'inventory.ini', text: 'x\n', upToDate: false }];
    expect(setupLines({ folder: '~/ansible', exists: false, inBashrc: false }, f, true)[0]).toBe('mkdir -p ~/ansible && cd ~/ansible');
    expect(setupLines({ folder: '~/ansible', exists: true, inBashrc: false }, f, true)[0]).toBe('cd ~/ansible');
    expect(setupLines({ folder: '~/ansible', exists: true, inBashrc: true }, f, false)[0]).toMatch(/^cat > ~\/ansible\/inventory.ini <</);
    expect(setupLines({ folder: '~/ansible', exists: false, inBashrc: true }, f, false)[0]).toBe('mkdir -p ~/ansible');
    expect(setupLines({ folder: '~/ansible', exists: true, inBashrc: true }, [{ ...f[0], upToDate: true }], false)).toEqual([]);
  });
});

describe('Ansible: what Run in Terminal types', () => {
  it('starts with mkdir and writes the inventory the first time', () => {
    const p = adhocPlan(state(), 'cn');
    expect(p.lines[0]).toBe('mkdir -p ~/ansible && cd ~/ansible');
    expect(p.lines[1]).toMatch(/^cat > inventory.ini <<'KG_END_/);
    expect(p.lines.at(-1)).toBe('ansible all -i inventory.ini -m setup');
    // The same state always gives the same lines: the preview is what gets typed.
    expect(adhocPlan(state(), 'cn')).toEqual(p);
  });

  it('only cds once the folder and file are there', () => {
    const first = adhocPlan(state(), 'cn');
    const st = state({ known: first.learn });
    const p = adhocPlan(st, 'cn');
    expect(p.lines).toEqual(['cd ~/ansible', 'ansible all -i inventory.ini -m setup']);
    expect(p.skipped).toEqual(['inventory.ini']);
    // Another control node knows nothing yet.
    expect(adhocPlan(st, 'other').lines[0]).toMatch(/^mkdir/);
    // Changing the inventory writes it again.
    const changed = state({ known: first.learn, inv: { groups: [...inv.groups, { name: 'x', hosts: [{ name: 'x1' }], vars: '' }] } });
    expect(adhocPlan(changed, 'cn').lines[1]).toMatch(/^cat > inventory.ini/);
  });

  it('drops the first line when ~/.bashrc points at the folder', () => {
    const first = adhocPlan(state(), 'cn');
    const known = { ...first.learn, [knownKey('cn', 'bashrc')]: bashrcValue('~/ansible', 'inventory.ini') };
    expect(adhocPlan(state({ known }), 'cn').lines).toEqual(['ansible all -m setup']);
    expect(adhocPlan(state({ known, invMode: 'existing' }), 'cn').lines).toEqual(['ansible all -m setup']);
    const book = { name: 'site', text: '- hosts: all\n  tasks: []\n' };
    const pb = playbookPlan(state({ known }), 'cn', book);
    expect(pb.lines[0]).toMatch(/^cat > ~\/ansible\/site.yml <</);
    expect(pb.lines.at(-1)).toBe('ansible-playbook ~/ansible/site.yml');
    const again = playbookPlan(state({ known: { ...known, ...pb.learn } }), 'cn', book);
    expect(again.lines).toEqual(['ansible-playbook ~/ansible/site.yml']);
    expect(playbookPlan(state({ known: { ...known, ...pb.learn } }), 'cn', book, true).lines).toEqual(['ansible-playbook ~/ansible/site.yml --syntax-check']);
  });

  it('uses the file already there without writing it', () => {
    const p = adhocPlan(state({ invMode: 'existing', known: { [knownKey('cn', '~/ansible')]: 'dir' } }), 'cn');
    expect(p.lines).toEqual(['cd ~/ansible', 'ansible all -i inventory.ini -m setup']);
  });

  it('runs ad hoc with the hosts on the command line', () => {
    const st = state({ invMode: 'inline', adhoc: { ...state().adhoc, pattern: 'web', module: 'ping' } });
    expect(adhocPlan(st, 'cn').lines).toEqual(['ansible all -i web01,10.0.0.2:2222, -u ops -m ping']);
    const mixed = adhocPlan(state({ invMode: 'inline' }), 'cn');
    expect(mixed.lines).toEqual(['ansible all -i web01,10.0.0.2:2222,db01, -m setup']);
    expect(mixed.notes[0]).toMatch(/different SSH users/);
    const pb = playbookPlan(state({ invMode: 'inline' }), 'cn', { name: 'site', text: 'x\n' });
    expect(pb.lines.join('\n')).not.toMatch(/inventory.ini/);
  });

  it('always writes the inventory for Write to Control Node', () => {
    const first = adhocPlan(state(), 'cn');
    const p = writeInventoryPlan(state({ known: first.learn }), 'cn');
    expect(p.lines[0]).toBe('cd ~/ansible');
    expect(p.lines[1]).toMatch(/^cat > inventory.ini/);
    expect(p.lines.at(-1)).toBe('ansible-inventory -i inventory.ini --graph');
  });
});
