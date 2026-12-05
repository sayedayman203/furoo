import { AccessGrants } from './access-grants';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

describe('AccessGrants', () => {
  it('unions roles and keeps each permission inside its assignment scope', () => {
    const g = AccessGrants.fromRows([
      { permissionCode: 'transfers.approve', allLocations: false, locationId: A },
      { permissionCode: 'transfers.approve', allLocations: false, locationId: B },
      { permissionCode: 'reports.view', allLocations: true, locationId: null },
      { permissionCode: 'pos.sell', allLocations: false, locationId: A },
    ]);
    expect(g.canAt('transfers.approve', A)).toBe(true);
    expect(g.canAt('transfers.approve', B)).toBe(true);
    expect(g.canAt('pos.sell', B)).toBe(false);
    expect(g.canAt('reports.view', B)).toBe(true);
    expect(g.locationsFor('transfers.approve')).toEqual([A, B]);
    expect(g.locationsFor('reports.view')).toBe('all');
    expect(g.has('roles.manage')).toBe(false);
  });

  it('an all-locations grant wins over a narrower grant of the same permission', () => {
    const g = AccessGrants.fromRows([
      { permissionCode: 'pos.sell', allLocations: false, locationId: A },
      { permissionCode: 'pos.sell', allLocations: true, locationId: null },
      { permissionCode: 'pos.sell', allLocations: false, locationId: B },
    ]);
    expect(g.locationsFor('pos.sell')).toBe('all');
  });

  it('grants nothing by default', () => {
    expect(AccessGrants.none().has('catalog.view')).toBe(false);
    expect(AccessGrants.none().locationsFor('catalog.view')).toEqual([]);
  });
});
