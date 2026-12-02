-- Seed shared vocabularies (extendable: add rows, no code changes needed).

insert into public.crops (slug, label_uk, label_ru, sort_order) values
  ('sweet_cherry', 'Черешня',  'Черешня',  1),
  ('sour_cherry',  'Вишня',    'Вишня',    2),
  ('peach',        'Персик',   'Персик',   3),
  ('apricot',      'Абрикос',  'Абрикос',  4),
  ('plum',         'Слива',    'Слива',    5),
  ('pear',         'Груша',    'Груша',    6),
  ('apple',        'Яблуня',   'Яблоня',   7)
on conflict (slug) do nothing;

insert into public.categories (slug, label_uk, label_ru, sort_order) values
  ('planting',         'Посадка',                  'Посадка',               1),
  ('pruning_training', 'Обрізка і формування',     'Обрезка и формирование', 2),
  ('trellis',          'Шпалера і опори',          'Шпалера и опоры',        3),
  ('care_soil',        'Догляд і ґрунт',           'Уход и почва',           4),
  ('irrigation',       'Полив',                    'Полив',                  5),
  ('fertilizing',      'Підживлення і добрива',    'Подкормка и удобрения',  6),
  ('protection',       'Захист рослин',            'Защита растений',        7),
  ('varieties',        'Сорти',                    'Сорта',                  8),
  ('pollination',      'Запилення',                'Опыление',               9),
  ('rootstocks',       'Підщепи',                  'Подвои',                10),
  ('climate_frost',    'Клімат і заморозки',       'Климат и заморозки',    11),
  ('harvest_sales',    'Урожай і збут',            'Урожай и сбыт',         12),
  ('nursery_orders',   'Розсадник і замовлення',   'Питомник и заказы',     13),
  ('other',            'Інше',                     'Другое',                14)
on conflict (slug) do nothing;
