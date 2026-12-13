import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, registry } from '@leyyo/core';
import { HttpApi } from '@leyyo/common-http';
import { Entity } from '@leyyo/entity';
import { EntityApi, EntityController } from '@leyyo/entity-http';
import { Authenticate, Public } from '@leyyo/security';
import { Controller } from '@leyyo/server';

@Entity('test.http.security.Bike', { mode: 'current' })
class Bike {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@HttpApi('/bikes')
class PublicBikeApi extends EntityApi(Bike, { routes: ['list', 'one', 'patch', 'remove'] }) {}

@Controller()
@Public()
class PublicBikeController extends EntityController(PublicBikeApi, Bike) {}

@HttpApi('/all-bikes')
class AllBikeApi extends EntityApi(Bike) {}

@Controller()
class AllBikeController extends EntityController(AllBikeApi, Bike) {}

describe('the security of the ref routes', () => {
  test('[entity-t772] only a served ref route authenticates, so a public entity API needs no security provider', () => {
    // No ref route is served: no security decorator, nothing asks for a provider (nvl-t640).
    assert.equal(registry.decoratorsOf(PublicBikeController, { def: Authenticate }).length, 0);
    assert.ok(!registry.classesBy(Authenticate).includes(PublicBikeController));
    // Every route served: the three ref routes take a machine token, as before.
    const members = registry
      .decoratorsOf(AllBikeController, { def: Authenticate })
      .map((e) => e.member)
      .sort();
    assert.deepEqual(members, ['ref', 'refsByCode', 'refsOf', 'rollupsOf']);
  });
});
