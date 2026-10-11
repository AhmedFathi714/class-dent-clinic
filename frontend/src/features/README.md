# Feature modules

Feature folders are added one vertical slice at a time. A feature owns its UI, model, data access, and feature-specific types. Cross-feature primitives stay under `src/shared`; application-wide routing, providers, and layout stay under `src/app`.

The implemented slices are `auth`, which owns the real session and access-control UI, and `reception`, which currently uses realistic local business data. Future module directories are intentionally not created until their slice starts.
