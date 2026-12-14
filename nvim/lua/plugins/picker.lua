return {
	{
		"folke/snacks.nvim",
		priority = 1000,
		lazy = false,
		opts = {
			picker = {
				enabled = true,
				-- show dotfiles/dot-dirs, but keep respecting .gitignore (`ignored` stays false).
				-- `.git` itself is excluded by snacks' hardcoded finder args.
				sources = {
					files = { hidden = true },
					grep = { hidden = true },
					explorer = { hidden = true },
				},
			},
			bigfile = { enabled = true },
			quickfile = { enabled = true },
			dashboard = { enabled = true },
			notifier = { enabled = true }, -- also renders LSP progress (see autocmds.lua)
			-- inline mermaid/images in markdown; conversion errors are surfaced because snacks hides them by default.
			image = { enabled = true, convert = { notify = true } },
		},
		keys = {
			{
				"<leader><space>",
				function()
					Snacks.picker.files()
				end,
				desc = "Find files",
			},
			{
				"<leader>ff",
				function()
					Snacks.picker.files()
				end,
				desc = "Find files",
			},
			{
				"<leader>fg",
				function()
					Snacks.picker.grep()
				end,
				desc = "Grep",
			},
			{
				"<leader>/",
				function()
					Snacks.picker.grep()
				end,
				desc = "Grep",
			},
			{
				"<leader>fb",
				function()
					Snacks.picker.buffers()
				end,
				desc = "Buffers",
			},
			{
				"<leader>fh",
				function()
					Snacks.picker.help()
				end,
				desc = "Help pages",
			},
			{
				"<leader>fd",
				function()
					Snacks.picker.diagnostics()
				end,
				desc = "Diagnostics",
			},
			{
				"<leader>fs",
				function()
					Snacks.picker.lsp_symbols()
				end,
				desc = "LSP symbols",
			},
			{
				"<leader>fr",
				function()
					Snacks.picker.lsp_references()
				end,
				desc = "LSP references",
			},
			{
				"<leader>ft",
				function()
					Snacks.terminal(nil, { count = vim.api.nvim_get_current_tabpage() })
				end,
				desc = "Toggle terminal (per tab)",
			},
			{
				"gd",
				function()
					Snacks.picker.lsp_definitions()
				end,
				desc = "Goto definition",
			},
		},
	},
}
