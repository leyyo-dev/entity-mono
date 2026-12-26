import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { editorEntries } from '@leyyo/cli-ts';
import { editor } from '@leyyo/entity/editor';
import { editorServiceOf, findingsOf } from './editor-service.ts';

const LEYYO_DIAGNOSTIC_CODE = 97000;

const ENTITIES = [
  "import { Field } from '@leyyo/core';",
  "import { DateParts, Derived, Entity, Exchange, Filterable, Relation, Sortable, Unique } from '@leyyo/entity';",
  '',
  "@Entity('velo.catalog.Brand')",
  'export class Brand {',
  "  @Field('leyyo.core.PlainText') id!: string;",
  "  @Field('leyyo.core.PlainText') name!: string;",
  "  @Field('leyyo.core.PlainText') country!: string;",
  '}',
  '',
  "@Entity('velo.catalog.Bike', { isolation: ['tenant'] })",
  'export class Bike {',
  "  @Field('leyyo.core.PlainText') id!: string;",
  "  @Field('leyyo.core.PlainText') @Filterable() @Sortable() model!: string;",
  "  @Field('leyyo.core.PlainText') @Unique({ with: ['modle'] }) serialNumber!: string;",
  "  @Field('object') @Relation(() => Brand) @Filterable() brand!: { id: string };",
  "  @Field('number') @Exchange({ at: 'soldAt' }) price!: number;",
  "  @Field('date') @DateParts() @Filterable() soldAt!: Date;",
  "  @Field('leyyo.core.PlainText') @Derived((d) => d, { from: ['model', 'colour'] }) slug!: string;",
  '}',
  '',
].join('\n');

const REPO = [
  "import { Repo } from '@leyyo/entity';",
  "import { Bike } from './bike.ts';",
  '',
  'export class BikeRepo extends Repo {',
  '  constructor() {',
  "    super(Bike, { collection: 'bikes' });",
  '  }',
  '}',
  '',
  'export async function run(bikes: BikeRepo): Promise<void> {',
  "  await bikes.findBy('serialNumber', 'SN-1');",
  "  await bikes.findBy('model', 'Trail');",
  '  await bikes.list(',
  "    { where: [{ name: 'brand.id', op: 'eq' }, { name: 'price', op: 'gt' }], orderBy: [{ name: 'slug', direction: 'asc' }] },",
  "    { select: ['model', 'brand.name', 'modl'] },",
  '  );',
  "  await bikes.list({ where: [{ name: 'soldAtParts.year', op: 'eq' }, { name: 'createdAt', op: 'gt' }] });",
  "  await bikes.report({ groupBy: ['model', 'price'], values: [{ as: 'total', fn: 'sum', name: 'price' }], where: [{ name: 'total', op: 'gt' }] });",
  "  await bikes.insert({ model: 'Trail', serialNumber: 'SN-2', colour: 'red' });",
  "  await bikes.update('b1', { price: 1 }, { unset: ['slug', 'nope'] });",
  "  await bikes.findBy('', 'x');",
  '}',
  '',
].join('\n');

describe('entity editor', () => {
  test('[entity-t127] warns on names that are no field of the entity', () => {
    const service = editorServiceOf({ 'src/bike.ts': ENTITIES, 'src/bike.repo.ts': REPO });
    assert.deepEqual(findingsOf(editor, service, 'src/bike.ts'), [
      "leyyo.entity.field: velo.catalog.Bike has no field 'modle'; did you mean 'model'?",
      "leyyo.entity.field: velo.catalog.Bike has no field 'colour'",
    ]);
    assert.deepEqual(findingsOf(editor, service, 'src/bike.repo.ts'), [
      "leyyo.entity.unique: findBy needs a @Unique field; 'model' of velo.catalog.Bike is not (leyyo.entity.not-unique at run time)",
      "leyyo.entity.filterable: 'price' of velo.catalog.Bike has no @Filterable(), so a filter by it fails with FilterFieldError",
      "leyyo.entity.sortable: 'slug' of velo.catalog.Bike has no @Sortable(), so a sort by it fails with FilterFieldError",
      "leyyo.entity.field: velo.catalog.Bike has no field 'modl'; did you mean 'model'?",
      "leyyo.entity.filterable: 'price' of velo.catalog.Bike has no @Filterable(), so a group by it fails with FilterFieldError",
      "leyyo.entity.field: velo.catalog.Bike has no field 'colour'",
      "leyyo.entity.field: velo.catalog.Bike has no field 'nope'",
    ]);
  });

  test('[entity-t128] completes field names by their use, through relations', () => {
    const service = editorServiceOf({ 'src/bike.ts': ENTITIES, 'src/bike.repo.ts': REPO });
    const context = service.contextOf('src/bike.repo.ts');
    const names = (text: string, delta: number): string[] =>
      (editor.completions?.(context, service.at('src/bike.repo.ts', text, delta)) ?? []).map(
        (c) => c.name,
      );
    assert.deepEqual(names("findBy('serialNumber'", 8), ['serialNumber']);
    assert.deepEqual(names("{ name: 'brand.id'", 9), [
      'id',
      'createdAt',
      'updatedAt',
      'model',
      'brand',
      'soldAt',
      'soldAtParts',
    ]);
    assert.deepEqual(names("'brand.name'", 7), [
      'brand.id',
      'brand.createdAt',
      'brand.createdBy',
      'brand.updatedAt',
      'brand.updatedBy',
      'brand.name',
      'brand.country',
    ]);
    const [first] =
      editor.completions?.(context, service.at('src/bike.repo.ts', "'modl'", 2)) ?? [];
    assert.deepEqual(first?.replacement, {
      start: service.at('src/bike.repo.ts', "'modl'", 1),
      length: 4,
    });
    assert.deepEqual(names('Repo } from', 1), []);
  });

  test('[entity-t1214] a relation named by an FQN is a relation, with no field names below it', () => {
    const named = ENTITIES.replace('@Relation(() => Brand)', "@Relation('velo.catalog.Brand')");
    const service = editorServiceOf({ 'src/bike.ts': named, 'src/bike.repo.ts': REPO });
    const completions = (text: string, delta: number): [string, string | undefined][] =>
      (
        editor.completions?.(
          service.contextOf('src/bike.repo.ts'),
          service.at('src/bike.repo.ts', text, delta),
        ) ?? []
      ).map((c) => [c.name, c.detail]);
    assert.equal(
      new Map(completions("{ name: 'brand.id'", 9)).get('brand'),
      'a relation of velo.catalog.Bike',
    );
    assert.deepEqual(completions("'brand.name'", 7), []);
    assert.equal(
      findingsOf(editor, service, 'src/bike.repo.ts').some((f) => f.includes('brand')),
      false,
    );
  });

  test('[entity-t129] fixes a misspelt name with the closest field', () => {
    const service = editorServiceOf({ 'src/bike.ts': ENTITIES, 'src/bike.repo.ts': REPO });
    const at = service.at('src/bike.repo.ts', "'modl'");
    const fixes =
      editor.fixes?.(service.contextOf('src/bike.repo.ts'), { start: at, length: 6 }, [
        LEYYO_DIAGNOSTIC_CODE,
      ]) ?? [];
    assert.deepEqual(
      fixes.map((f) => [f.description, f.changes[0]?.edits]),
      [["Change to 'model'", [{ start: at + 1, length: 4, newText: 'model' }]]],
    );
    assert.deepEqual(
      editor.fixes?.(service.contextOf('src/bike.repo.ts'), { start: at, length: 6 }, [2304]),
      [],
    );
  });

  test('[entity-t130] reads the entity of Repo<T>, FQN.of and base classes', () => {
    const service = editorServiceOf({
      'src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.catalog');\n",
      'src/part.ts': [
        "import { Field } from '@leyyo/core';",
        "import { Entity, Repo, Unique } from '@leyyo/entity';",
        "import { FQN } from './namespace.ts';",
        'class Base {',
        "  @Field('leyyo.core.PlainText') sku!: string;",
        '}',
        "@Entity(FQN.of('Part'))",
        'export class Part extends Base {',
        "  @Field('leyyo.core.PlainText') @Unique() code!: string;",
        '}',
        'export async function run(parts: Repo<Part>): Promise<void> {',
        "  await parts.findBy('code', 'x');",
        "  await parts.findBy('sku', 'x');",
        "  await parts.insert({ sku: 'a', size: 1 });",
        '}',
        '',
      ].join('\n'),
    });
    assert.deepEqual(findingsOf(editor, service, 'src/part.ts'), [
      "leyyo.entity.unique: findBy needs a @Unique field; 'sku' of velo.catalog.Part is not (leyyo.entity.not-unique at run time)",
      "leyyo.entity.field: velo.catalog.Part has no field 'size'",
    ]);
  });

  test('[entity-t131] completes and checks the actions of an entity from its texts', () => {
    const service = editorServiceOf({
      'src/assets/i18n/en.json': JSON.stringify({
        'velo.catalog.Bike': {
          actions: {
            reserve: 'Reserve',
            'reserve#confirm': 'Reserve this bike?',
            repair: 'Repair',
          },
        },
      }),
      'src/assets/i18n/tr.json': '{ not json yet',
      'src/perms.ts': [
        "export const RESERVE = 'velo.catalog.Bike:reserve';",
        "export const IMMUTABLE = 'velo.catalog.Bike:set-immutable';",
        "export const TYPO = 'velo.catalog.Bike:reserv';",
        "export const OTHER = 'velo.orders.Order:anything';",
        "export const TYPING = 'velo.catalog.B';",
        '',
      ].join('\n'),
    });
    assert.deepEqual(findingsOf(editor, service, 'src/perms.ts'), [
      "leyyo.entity.action: velo.catalog.Bike has no action 'reserv' in its texts (src/assets/i18n, actions); did you mean 'reserve'?",
    ]);
    const context = service.contextOf('src/perms.ts');
    const names = (text: string, delta: number): string[] =>
      (editor.completions?.(context, service.at('src/perms.ts', text, delta)) ?? []).map(
        (c) => c.name,
      );
    const all = [
      'velo.catalog.Bike:reserve',
      'velo.catalog.Bike:repair',
      'velo.catalog.Bike:set-immutable',
      'velo.catalog.Bike:set-marker',
    ];
    assert.deepEqual(names("'velo.catalog.B'", 15), all);
    assert.deepEqual(names("'velo.catalog.Bike:reserve'", 20), all);
    assert.deepEqual(names("'velo.orders.Order", 5), []);
    const at = service.at('src/perms.ts', "'velo.catalog.Bike:reserv'");
    const [fix] = editor.fixes?.(context, { start: at, length: 3 }, [LEYYO_DIAGNOSTIC_CODE]) ?? [];
    assert.equal(fix?.changes[0]?.edits[0]?.newText, 'velo.catalog.Bike:reserve');
  });

  test('[entity-t132] warns on a validator that refuses every value of the field type', () => {
    const service = editorServiceOf({
      'src/rental.ts': [
        "import { Email, Field, Integer } from '@leyyo/core';",
        "import { Equals, Min, MinItems, MinLength } from '@leyyo/rule-validator';",
        "import { Entity } from '@leyyo/entity';",
        "@Entity('velo.catalog.Rental')",
        'export class Rental {',
        "  @Field('leyyo.core.Integer') @MinLength(3) days!: number;",
        "  @Field('leyyo.core.PlainText | undefined') @Min(1) @Email() note?: string;",
        "  @Field('List<leyyo.core.PlainText>') @MinLength(2) @MinLength.items(2) @MinItems(1) tags!: string[];",
        '  @Field() @Integer() @MinItems(1) count!: number;',
        '  @Field() @MinLength(1) at?: Date;',
        "  @Field('velo.catalog.Size') @MinLength(1) @Equals('s') size!: string;",
        "  @Field('leyyo.core.PlainText') plain!: string;",
        '}',
        'export class NotAnEntity {',
        "  @Field('number') @MinLength(3) other!: number;",
        '}',
        '',
      ].join('\n'),
    });
    assert.deepEqual(findingsOf(editor, service, 'src/rental.ts'), [
      "leyyo.entity.field-rule: @MinLength checks a text, but days is a number (@Field 'leyyo.core.Integer'): every value would fail it",
      "leyyo.entity.field-rule: @Min checks a number, but note is a text (@Field 'leyyo.core.PlainText | undefined'): every value would fail it",
      "leyyo.entity.field-rule: @MinLength checks a text, but tags is a list (@Field 'List<leyyo.core.PlainText>'): every value would fail it",
      'leyyo.entity.field-rule: @MinItems checks a list, but count is a number (its type number): every value would fail it',
      'leyyo.entity.field-rule: @MinLength checks a text, but at is a date (its type Date): every value would fail it',
    ]);
  });

  test('[entity-t133] is declared for @leyyo/cli-ts in the package.json of @leyyo/entity', () => {
    const http = fileURLToPath(new URL('../../http', import.meta.url));
    const found = editorEntries.declared(http).find((e) => e.pkg === '@leyyo/entity');
    assert.equal(found?.file.replaceAll(path.sep, '/').endsWith('/dist/editor/index.js'), true);
    assert.equal(editor.name, '@leyyo/entity');
  });
});
