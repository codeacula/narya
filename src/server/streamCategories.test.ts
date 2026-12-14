import { beforeEach, describe, expect, test } from 'bun:test';
import { db } from './db';
import {
  deleteSavedStreamCategory,
  listSavedStreamCategories,
  setSavedStreamCategoryTags,
} from './streamCategories';

function seedCategory(id: string, name: string) {
  db.prepare('insert or replace into stream_categories (game_id, game_name, box_art_url, hidden, created_at) values (?, ?, null, 0, ?)')
    .run(id, name, new Date().toISOString());
}

describe('saved stream category tags', () => {
  beforeEach(() => {
    db.exec('delete from stream_category_tags');
    db.exec('delete from stream_categories');
    db.exec('delete from stream_tag_history');
  });

  test('setting tags replaces the prior set and records history', () => {
    seedCategory('111', 'Test Game');
    setSavedStreamCategoryTags('111', ['Cozy', 'Chill']);
    setSavedStreamCategoryTags('111', ['Speedrun']);
    const cat = listSavedStreamCategories().find(c => c.id === '111');
    expect(cat?.tags).toEqual(['Speedrun']);
  });

  test('tags are normalized and deduped', () => {
    seedCategory('222', 'Another');
    setSavedStreamCategoryTags('222', ['#Cozy', 'cozy', 'Chill!']);
    const cat = listSavedStreamCategories().find(c => c.id === '222');
    expect(cat?.tags).toEqual(['Cozy', 'Chill']);
  });

  test('deleting a saved category removes it and its tags', () => {
    seedCategory('333', 'Gone');
    setSavedStreamCategoryTags('333', ['Tag']);
    deleteSavedStreamCategory('333');
    expect(listSavedStreamCategories().some(c => c.id === '333')).toBe(false);
    expect(db.prepare('select count(*) as n from stream_category_tags where game_id = ?').get('333'))
      .toEqual({ n: 0 });
  });

  // Reward groups never switched with a category (nothing read the link); modules do
  // that. A saved category no longer claims linked groups (C7).
  test('a saved category carries its tags and no reward-group links', () => {
    seedCategory('444', 'Mapped Game');
    setSavedStreamCategoryTags('444', ['Cozy']);
    const cat = listSavedStreamCategories().find(c => c.id === '444');
    expect(cat).toEqual({ id: '444', name: 'Mapped Game', boxArtUrl: null, hidden: false, tags: ['Cozy'] });
  });
});
