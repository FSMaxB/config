// Pi system prompt sections forwarded to Claude Code next to the skills block. A module of its own so tests can
// import it without activating the extension.

/**
 * Sections that tell the model what codemode scripts can reach, which the codemode tool description does not list:
 * `codemode` (pi's `CODEMODE_TOOL_NAME`) the tools and namespaces scripts can call, including MCP servers that are
 * still connecting, `mcp_servers` (pi's `MCP_SERVERS_SECTION`) the MCP servers codemode cannot list because they
 * failed or need a sign-in. pi's package entry point exports neither name.
 */
const FORWARDED_SECTION_NAMES = ["mcp_servers", "codemode"] as const;

/** The forwarded sections of pi's system prompt with their `<name>` tags, joined by blank lines; undefined when it has none. */
export function extractForwardedSections(systemPrompt: string | undefined): string | undefined {
	if (!systemPrompt) return undefined;
	const sections = FORWARDED_SECTION_NAMES
		.map((name) => extractSection(systemPrompt, name))
		.filter((section): section is string => section !== undefined);
	return sections.length > 0 ? sections.join("\n\n") : undefined;
}

function extractSection(systemPrompt: string, name: string): string | undefined {
	// pi renders extension sections after its own ones (project context, skills, cwd), so the last opening tag is the
	// section itself even when a context file quotes the tag.
	const openingTag = `<${name}>\n`;
	const closingTag = `\n</${name}>`;
	const start = systemPrompt.lastIndexOf(openingTag);
	if (start === -1) return undefined;
	const end = systemPrompt.indexOf(closingTag, start + openingTag.length);
	if (end === -1) return undefined;
	return systemPrompt.slice(start, end + closingTag.length);
}
