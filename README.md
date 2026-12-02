# MindBuilder-WEB

## Database data sources

In knowledge-base settings, add **Database**. On the first **Database connection**
step, choose PostgreSQL or MySQL, then choose business-row sync or data-dictionary
sync. Enter the host, port and database name, plus the username and account
password. Data-dictionary mode requires Wiki on the target knowledge base.

The host must be a private IP and its host/port must match exactly one target in the
deployment administrator's tenant-scoped database/SSRF allowlist. SSRF validation
does not match the database name, username or password; the database account's
grants govern which database it can access. Table/column rules and relationships
remain administrator-controlled. DNS hostnames and unapproved network targets are
rejected before dialing. Ask the deployment administrator to register the database
host/port before testing. Credentials are encrypted at rest.

After upgrading from the former endpoint-based configuration, replace the saved
connection details and reselect tables; the old resource identifiers are no longer
accepted.

Test the connection, select approved tables/views and save. Only metadata is
imported, not business rows, files or images. An empty selection retracts existing
dictionary documents on the next sync. Deletion sync cannot be disabled.

In edit mode, database engine and integration mode are fixed to the existing
connector type. Saved connection details are not echoed. Choose **Update** to
replace credentials using direct database connection fields. Next saves replacement
credentials before loading resources; Cancel does not undo this credential change. After
revoking fields or tables, update the mapping/selection, run a sync, and verify
Wiki updates. Deleting the data source alone does not purge imported copies.

## Business-row knowledge and read-only queries

**PostgreSQL Knowledge** and **MySQL Knowledge** use the same administrator-approved
endpoints. Select tables, then map a unique key, update timestamp, optional logical
deletion column, and Markdown templates such as `# {{.title}}`. Only approved
columns appear. Use the preview button to inspect generated Markdown without
saving mappings or importing documents. Preview requires contributor-or-higher
membership and durable audit storage. File/image downloads and FAQ mapping are not supported. Business
copies inherit the entire target knowledge base's permissions; use only approved
AI views that every knowledge-base reader may see.

The **Read-only business query** action shows selected schema and executes SQL with
a required business question for audit. The backend checks the current user's
active workspace membership, exact `query_roles` endpoint binding, approved
columns/relationships, SQL AST, read-only grants, limits, timeout and query cost.
No binding means no access. There is no client-side permission override. Results
display actual SQL and truncation information as JSON without rendering HTML.
These are controlled pilot features, not million-row streaming, arbitrary sync SQL,
dictionary editing, native FAQ, or a business-database MCP endpoint.
