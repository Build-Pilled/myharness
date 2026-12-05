# Input delivery

Person input has its own durable outbox; bot input has a separate incoming ledger.
Transport acceptance is not proof of model pickup. Failed or ambiguous dispatch is
kept inspectable and is not automatically resent as new input. A manual Retry is an
intentional new attempt and may repeat work when the earlier pickup was unknown.
Queue edits reserve their item; deleting a session removes its owned recovery data.

A bot-message batch preserves each original sender frame inside its JSON item text.
A Pi terminal mailbox delivers original framed text, not that batch envelope.
A Claude terminal holds exclusive native ownership without mailbox injection.
The native transcript and confirmed pickup records are authoritative after restart.
Compaction is serialized against dispatch and never resumes a paused person queue.
