
CREATE TABLE IF NOT EXISTS public.user_merchants (
    merchant_id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    merchant_name TEXT NOT NULL,
    default_category TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE(user_id, merchant_name)
);

ALTER TABLE public.user_merchants ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own merchants"
    ON public.user_merchants
    FOR SELECT
    USING (auth.uid() = user_id);

CREATE POLICY "Users can insert their own merchants"
    ON public.user_merchants
    FOR INSERT
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own merchants"
    ON public.user_merchants
    FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete their own merchants"
    ON public.user_merchants
    FOR DELETE
    USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION update_modified_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER update_user_merchants_modtime
    BEFORE UPDATE ON public.user_merchants
    FOR EACH ROW
    EXECUTE FUNCTION update_modified_column();
