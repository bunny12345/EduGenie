begin;

alter table public.curriculum_diagrams
  drop constraint if exists curriculum_diagrams_lesson_link_check,
  add constraint curriculum_diagrams_lesson_link_check
    check (status <> 'approved' or (
      lesson_id is not null and (
        (bank_item_id is not null and concept_title is null) or
        (bank_item_id is null and nullif(btrim(concept_title), '') is not null)
      )
    ));

commit;
