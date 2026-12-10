ALTER TABLE prompt_library
    DROP CONSTRAINT IF EXISTS prompt_library_name_check,
    ADD CONSTRAINT prompt_library_name_length_check
        CHECK (length(name) BETWEEN 1 AND 30),
    DROP CONSTRAINT IF EXISTS prompt_library_description_check,
    ADD CONSTRAINT prompt_library_description_length_check
        CHECK (length(description) <= 80);
