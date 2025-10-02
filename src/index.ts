#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import axios from 'axios';
import * as cheerio from 'cheerio';

interface SearchResult {
  title: string;
  url: string;
  description: string;
}

interface SearchEngine {
  name: string;
  url: string;
  parseResults: ($: any, limit: number) => SearchResult[];
}

const isValidSearchArgs = (args: any): args is { query: string; limit?: number; engine?: string } =>
  typeof args === 'object' &&
  args !== null &&
  typeof args.query === 'string' &&
  (args.limit === undefined || typeof args.limit === 'number') &&
  (args.engine === undefined || typeof args.engine === 'string');

class WebSearchServer {
  private server: Server;

  private searchEngines: SearchEngine[] = [
    {
      name: 'duckduckgo',
      url: 'https://html.duckduckgo.com/html/',
      parseResults: ($, limit) => {
        const results: SearchResult[] = [];
        $('.result.results_links_deep').each((i: number, element: any) => {
          if (i >= limit) return false;

          const titleElement = $(element).find('.result__title a');
          const urlElement = $(element).find('.result__title a');
          const snippetElement = $(element).find('.result__snippet');

          if (titleElement.length && urlElement.length) {
            const url = urlElement.attr('href');
            if (url && url.startsWith('http')) {
              results.push({
                title: titleElement.text().trim(),
                url: url,
                description: snippetElement.text().trim() || '',
              });
            }
          }
        });
        return results;
      }
    },
    {
      name: 'google',
      url: 'https://www.google.com/search',
      parseResults: ($, limit) => {
        const results: SearchResult[] = [];
        $('div.g').each((i: number, element: any) => {
          if (i >= limit) return false;

          const titleElement = $(element).find('h3');
          const linkElement = $(element).find('a');
          const snippetElement = $(element).find('.VwiC3b');

          if (titleElement.length && linkElement.length) {
            const url = linkElement.attr('href');
            if (url && url.startsWith('http')) {
              results.push({
                title: titleElement.text(),
                url: url,
                description: snippetElement.text() || '',
              });
            }
          }
        });
        return results;
      }
    }
  ];

  constructor() {
    this.server = new Server(
      {
        name: 'web-search',
        version: '0.1.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupToolHandlers();
    
    this.server.onerror = (error) => console.error('[MCP Error]', error);
    process.on('SIGINT', async () => {
      await this.server.close();
      process.exit(0);
    });
  }

  private setupToolHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'search',
          description: 'Search the web using multiple search engines (no API key required)',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Search query',
              },
              limit: {
                type: 'number',
                description: 'Maximum number of results to return (default: 5)',
                minimum: 1,
                maximum: 10,
              },
              engine: {
                type: 'string',
                description: 'Search engine to use (default: duckduckgo, options: duckduckgo, google)',
                enum: ['duckduckgo', 'google'],
              },
            },
            required: ['query'],
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      if (request.params.name !== 'search') {
        throw new McpError(
          ErrorCode.MethodNotFound,
          `Unknown tool: ${request.params.name}`
        );
      }

      if (!isValidSearchArgs(request.params.arguments)) {
        throw new McpError(
          ErrorCode.InvalidParams,
          'Invalid search arguments'
        );
      }

      const query = request.params.arguments.query;
      const limit = Math.min(request.params.arguments.limit || 5, 10);
      const engine = request.params.arguments.engine || 'duckduckgo';

      try {
        const results = await this.performSearch(query, limit, engine);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(results, null, 2),
            },
          ],
        };
      } catch (error) {
        if (axios.isAxiosError(error)) {
          return {
            content: [
              {
                type: 'text',
                text: `Search error: ${error.message}`,
              },
            ],
            isError: true,
          };
        }
        throw error;
      }
    });
  }

  private async performSearch(query: string, limit: number, engineName: string): Promise<SearchResult[]> {
    const engine = this.searchEngines.find(e => e.name === engineName);
    if (!engine) {
      throw new Error(`Search engine '${engineName}' not found. Available engines: ${this.searchEngines.map(e => e.name).join(', ')}`);
    }

    const response = await axios.get(engine.url, {
      params: engine.name === 'duckduckgo' ? { q: query } : { q: query },
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      }
    });

    const $ = cheerio.load(response.data);
    return engine.parseResults($, limit);
  }

  async run() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error('Web Search MCP server running on stdio');
  }
}

const server = new WebSearchServer();
server.run().catch(console.error);
