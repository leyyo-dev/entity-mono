import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Container, Field, PipelineSettings } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Derived,
  Entity,
  entityContext,
  EntityPart,
  Relation,
  repositories,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { EntityResolver } from '@leyyo/entity-graphql';
import { graphqlEngine, GraphqlResolver, type GraphqlRuntime } from '@leyyo/graphql';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { printSchema } from 'graphql';

// The fields of an entity with a part of another package (`@EntityPart`).

@Entity('test.parts.gql.Rating', { mode: 'current' })
class Rating {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.parts.gql.Item', { mode: 'current' })
class Item {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@EntityPart('test.parts.gql.DoorEng', { of: Item, at: 'extensions.doorEng.data' })
export class DoorEng {
  @Field('leyyo.core.Integer')
  widthCm!: number;
  @Field('object | undefined')
  @Relation(() => Rating)
  rating?: unknown;
  @Field('leyyo.core.Integer | undefined')
  @Derived((d) => (d['widthCm'] as number) * 10, { from: ['widthCm'], when: 'read' })
  widthMm?: number;
}

@GraphqlResolver(Item)
class ItemResolver extends EntityResolver(Item) {}

let runtime: GraphqlRuntime;
let items: Repo;

beforeAll(async () => {
  config.load({ sources: [testTool.source()] });
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  await repoOf(Rating, { collection: 'ratings', ids: 'given' }).insert({ id: 'r1', name: 'EI60' });
  items = repoOf(Item, { collection: 'items', ids: 'given' });
  runtime = graphqlEngine.create({
    resolvers: [ItemResolver],
    container: new Container({ classes: [ItemResolver] }),
    pipeline: new PipelineSettings(),
  });
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  config.$testReset();
});

describe('the fields of an entity with parts', () => {
  test('[entity-t1188] a part is a type of the schema, its relations and computed fields are answered in it', async () => {
    assert.match(printSchema(runtime.schema), /type DoorEng \{\n {2}widthCm: Float!/);
    await items.insert({
      id: 'i1',
      name: 'Door',
      extensions: { doorEng: { data: { widthCm: 90, rating: { id: 'r1' } } } },
    });
    await items.insert({ id: 'i2', name: 'Plain' });
    const query = `query ($id: String!) {
      item(id: $id) { extensions { doorEng { data { widthCm widthMm rating } } } }
    }`;
    const read = async (id: string): Promise<unknown> => {
      const result = await runtime.execute({ query, variables: { id } });
      return JSON.parse(JSON.stringify(result));
    };
    testMatch.same(await read('i1'), {
      data: {
        item: {
          extensions: {
            doorEng: { data: { widthCm: 90, widthMm: 900, rating: { id: 'r1', name: 'EI60' } } },
          },
        },
      },
    });
    testMatch.same(await read('i2'), { data: { item: { extensions: null } } });
  });
});
