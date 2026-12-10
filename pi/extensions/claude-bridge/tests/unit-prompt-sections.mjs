import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractForwardedSections } from "../src/prompt-sections.ts";

const mcpServersSection = "<mcp_servers>\n- linear: not connected yet\n</mcp_servers>";
const codemodeSection = "<codemode>\nNamespaces of tools scripts can call:\n- linear: Linear issues\n</codemode>";

function piPrompt(...sections) {
	return ["You are a coding assistant running inside pi.", ...sections].join("\n\n");
}

describe("forwarded prompt sections", () => {
	it("returns the mcp_servers and codemode sections in that order", () => {
		// arrange
		const systemPrompt = piPrompt("<cwd>\n/repo\n</cwd>", codemodeSection, mcpServersSection);
		const expected = `${mcpServersSection}\n\n${codemodeSection}`;
		// act
		const forwarded = extractForwardedSections(systemPrompt);
		// assert
		assert.equal(forwarded, expected);
	});

	it("takes the section, not a copy of its tag quoted by a context file", () => {
		// arrange
		const projectContext = "<project_context>\nThe <codemode>\nquoted\n</codemode> tag\n</project_context>";
		const systemPrompt = piPrompt(projectContext, codemodeSection);
		const expected = codemodeSection;
		// act
		const forwarded = extractForwardedSections(systemPrompt);
		// assert
		assert.equal(forwarded, expected);
	});

	it("returns undefined for a prompt without complete forwarded sections", () => {
		// arrange
		const inputs = [undefined, "", piPrompt("<cwd>\n/repo\n</cwd>"), piPrompt("<codemode>\nno closing tag")];
		// act
		const results = inputs.map((input) => extractForwardedSections(input));
		// assert
		assert.deepEqual(results, [undefined, undefined, undefined, undefined]);
	});
});
