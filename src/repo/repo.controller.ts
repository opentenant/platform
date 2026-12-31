import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Session,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { withSupabase, SupabaseCtx } from '@supabase/server/adapters/nestjs';
import { supabaseEnv, config as appConfig } from '../config';
import { CreatePipelineDTO, PipelineConfig, UpdatePipelineDTO } from '../types';
import { PipelineService } from './repo.service';
import { getGitAdapter } from 'git-adapter';
import type { Platform } from 'git-adapter';
import { githubOAuthClient } from '../git/github-auth';
import { gitlabOAuthClient } from '../git/gitlab-auth';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runCommand } from '../k8s/helm';
import { parse as parseYaml } from 'yaml';
import { ChartValuesDto, JsonSchemaDto } from '../types';
@Controller('git')
@UseGuards(withSupabase({ auth: 'user', env: supabaseEnv }))
@ApiBearerAuth('user')
export class PipelineController {
  constructor(private readonly pipelineService: PipelineService) {}

  @Get('charts/values')
  @ApiExtraModels(JsonSchemaDto)
  @ApiOkResponse({ type: ChartValuesDto })
  @ApiQuery({ name: 'source', required: false })
  @ApiQuery({ name: 'repo', required: false })
  @ApiQuery({ name: 'version', required: false })
  async values(
    @Query('source') source = '',
    @Query('repo') repo = '',
    @Query('version') version = '',
  ): Promise<ChartValuesDto> {
    // check `source` against the host's chart whitelist here
    if (!source || source.startsWith('-') || version.startsWith('-'))
      throw new BadRequestException('Invalid chart reference');

    const args = ['pull'];
    if (/^(oci|https):\/\//.test(source)) {
      const tag = /^(oci:.*):([^/:]+)$/.exec(source);
      args.push(tag ? tag[1] : source);
      if (source.startsWith('oci:')) version = tag?.[2] ?? version;
      else version = '';
    } else {
      const name = source.split('/').pop()!;
      if (repo.startsWith('oci://'))
        args.push(repo.endsWith('/' + name) ? repo : `${repo}/${name}`);
      else if (repo.startsWith('https://')) args.push(name, '--repo', repo);
      else throw new BadRequestException('No repository URL for this chart');
    }
    if (version) args.push('--version', version);

    const dir = await mkdtemp(join(tmpdir(), 'chart-'));
    try {
      await runCommand('helm', [...args, '--untar', '--untardir', dir]);
      const root = join(dir, (await readdir(dir))[0]);
      const read = (f: string) =>
        readFile(join(root, f), 'utf8').catch(() => '');
      const schema = await read('values.schema.json');
      return {
        values: parseYaml(await read('values.yaml')) ?? {},
        schema: schema ? JSON.parse(schema) : null,
      };
    } catch (e) {
      throw new BadRequestException(
        `Could not read the chart: ${(e as { stderr?: string }).stderr || (e as Error).message}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  @Get('login/:provider/init')
  @ApiParam({ name: 'provider', enum: ['github', 'gitlab'] })
  async initGitLogin(
    @Param('provider') provider: 'github' | 'gitlab',
    @Query('projectId') projectId: string,
    @Session() session: Record<string, any>,
    @SupabaseCtx('userClaims') user,
  ) {
    if (!user?.id) {
      throw new UnauthorizedException('supabase_user_required');
    }

    // Store projectId in session for redirect after OAuth
    session.projectRedirect = projectId;

    let redirectUri: string;
    if (provider === 'github') {
      redirectUri = githubOAuthClient.code.getUri() + '&allow_signup=true';
    } else {
      redirectUri = gitlabOAuthClient.code.getUri();
    }
    return { redirectUri };
  }

  // ---- whoami ----
  @Get('whoami')
  async whoami(
    @Query('provider') provider: Platform,
    @SupabaseCtx('userClaims') user,
  ) {
    return this.pipelineService.whoami(user!.id, provider);
  }

  // ---- list repos ----
  @Get(':platform/repos')
  @ApiParam({ name: 'platform', enum: ['github', 'gitlab'] })
  async listRepos(
    @Param('platform') platform: Platform,
    @SupabaseCtx('userClaims') user,
  ) {
    const session = await this.pipelineService.getSessionForUser(
      user!.id,
      platform,
    );

    const adapter = getGitAdapter(platform, {
      customGitlab: {
        apiUrl: appConfig.customGitlabHost,
        agentUser: appConfig.customGitlabAgentUser,
      },
      github: { agentUser: appConfig.githubAgentUser },
      gitlab: { agentUser: appConfig.gitlabComAgentUser },
    });
    return adapter.listRepos(session.accessToken, { page: 0, perPage: 100 });
  }

  // ---- browse directory contents ----
  @Get(':platform/repos/:repo/contents/*')
  @ApiParam({ name: 'platform', enum: ['github', 'gitlab'] })
  @ApiParam({ name: 'repo' })
  async contents(
    @Param('platform') platform: Platform,
    @Param('repo') repo: string,
    @Param('0') starPath: string,
    @Query('ref') ref: string,
    @SupabaseCtx('userClaims') user,
  ) {
    const decodedRepo = decodeURIComponent(repo);
    const path = starPath || '';
    return this.pipelineService.getContents(
      user!.id,
      platform,
      decodedRepo,
      path,
      ref || 'main',
    );
  }

  @Post('pipeline')
  async attachPipeline(
    @Body() body: CreatePipelineDTO,
    @SupabaseCtx('userClaims') user,
  ): Promise<PipelineConfig> {
    return this.pipelineService.attachPipeline(user!.id, body);
  }

  @Post('repo')
  async createRepo(
    @Body() body: CreatePipelineDTO,
    @SupabaseCtx('userClaims') user,
  ): Promise<PipelineConfig> {
    return this.pipelineService.createRepo(user!.id, body);
  }

  @Get('pipeline/:projectId')
  @ApiParam({ name: 'projectId' })
  async getPipeline(
    @Param('projectId') projectId: string,
    @SupabaseCtx('userClaims') user,
  ) {
    return this.pipelineService.getPipeline(user!.id, projectId);
  }

  @Put('pipeline/:projectId')
  @ApiParam({ name: 'projectId' })
  async updatePipeline(
    @Param('projectId') projectId: string,
    @Body() body: UpdatePipelineDTO,
    @SupabaseCtx('userClaims') user,
  ) {
    return this.pipelineService.updatePipeline(user!.id, projectId, body);
  }

  @Delete('pipeline/:projectId')
  @ApiParam({ name: 'projectId' })
  async detachPipeline(
    @Param('projectId') projectId: string,
    @SupabaseCtx('userClaims') user,
  ) {
    return this.pipelineService.detachPipeline(user!.id, projectId);
  }

  @Get('pipelines')
  async listPipelines(@SupabaseCtx('userClaims') user) {
    return this.pipelineService.listPipelinesForUser(user!.id);
  }
}
