
DROP POLICY IF EXISTS "canvas_realtime_receive" ON realtime.messages;
DROP POLICY IF EXISTS "canvas_realtime_send" ON realtime.messages;
DROP POLICY IF EXISTS "canvas_realtime_document_saved_send" ON realtime.messages;

CREATE POLICY "canvas_realtime_receive"
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  (SELECT private.is_active_user())
  AND extension IN ('broadcast', 'presence')
  AND realtime.topic() ~ '^canvas-document:[0-9a-fA-F-]{36}$'
  AND EXISTS (
    SELECT 1
    FROM public.canvas_documents AS documento
    WHERE documento.id = (substring(realtime.topic() from 17))::uuid
  )
);

CREATE POLICY "canvas_realtime_send"
ON realtime.messages
FOR INSERT
TO authenticated
WITH CHECK (
  (SELECT private.is_active_user())
  AND extension = 'presence'
  AND realtime.topic() ~ '^canvas-document:[0-9a-fA-F-]{36}$'
  AND EXISTS (
    SELECT 1
    FROM public.canvas_documents AS documento
    WHERE documento.id = (substring(realtime.topic() from 17))::uuid
  )
);

CREATE POLICY "canvas_realtime_document_saved_send"
ON realtime.messages
FOR INSERT
TO authenticated
WITH CHECK (
  (SELECT private.is_active_user())
  AND extension = 'broadcast'
  AND event = 'document_saved'
  AND realtime.topic() ~ '^canvas-document:[0-9a-fA-F-]{36}$'
  AND EXISTS (
    SELECT 1
    FROM public.canvas_documents AS documento
    WHERE documento.id = (substring(realtime.topic() from 17))::uuid
      AND (
        documento.created_by = (SELECT auth.uid())
        OR (SELECT private.is_admin())
      )
  )
);
