"""keel 1.5: sign-in middleware followed through local copies, NestJS guards, Flask and Django sign-in decorators."""

import json

from keel import pipeline

from .test_stacks import names, project
from .test_v1_issues import node, rules


def no_auth(g):
    return sorted(f["node"] for f in rules(g, "security.no-auth-check"))


def test_a1_local_copies_of_the_sign_in_middleware(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "routes.js": """const router=express.Router(); const AuthMiddleware=require('./auth'); const { guard } = require('./guards'); const C=require('./c');
const requireUser = (req, res, next) => AuthMiddleware.verifyToken(req, res, next);
const logIt = (req, res, next) => { console.log(req.path); next(); };
router.get('/mine', requireUser, C.list);
router.post('/shared', guard, C.remove);
router.get('/logged', logIt, C.list);
module.exports=router;""",
                "guards.js": "const AuthMiddleware=require('./auth');\nexports.guard = (req, res, next) => AuthMiddleware.verifyToken(req, res, next);\n",
                "auth.js": "module.exports={verifyToken(req,res,next){return next()}};",
                "c.js": "module.exports={list(req,res){return 1}, remove(req,res){return 2}};",
                "keel.json": json.dumps({"auth": {"middleware": ["verifyToken"]}}),
            },
        )
    )
    assert node(g, "GET /mine")["access"] == "Signed in"
    assert node(g, "POST /shared")["access"] == "Signed in"
    assert no_auth(g) == ["ep:GET /logged"]


def test_a1_copy_without_config(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "r.js": """const router=express.Router(); const passport=require('passport');
const gate = (req, res, next) => passport.authenticate('jwt', { session: false })(req, res, next);
const maybeUser = (req, res, next) => passport.authenticate(['jwt', 'anonymous'], { session: false })(req, res, next);
router.get('/a', gate, (req,res)=>res.send(1));
router.get('/b', maybeUser, (req,res)=>res.send(2));
module.exports=router;"""
            },
        )
    )
    assert no_auth(g) == ["ep:GET /b"]  # anonymous is allowed through: not a sign-in check


def test_flask_sign_in_decorators(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "app.py": """from flask import Flask
from flask_login import login_required
from flask_jwt_extended import jwt_required
from functools import lru_cache
app = Flask(__name__)

@app.route('/me')
@login_required
def me():
    return {}

@app.route('/token', methods=['POST'])
@jwt_required()
def token():
    return {}

@app.route('/report')
@lru_cache(maxsize=1)
def report():
    return {}
"""
            },
        )
    )
    assert node(g, "GET /me")["access"] == "Signed in" or "ep:GET /me" not in no_auth(g)
    assert no_auth(g) == ["ep:GET /report"]


NEST = {
    "src/main.ts": """import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
async function bootstrap() { const app = await NestFactory.create(AppModule); app.setGlobalPrefix('api'); await app.listen(3000); }
bootstrap();""",
    "src/users/users.controller.ts": """import { Controller, Get, Post, Param, Body, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { UsersService } from './users.service';
@Controller('users')
@UseGuards(AuthGuard('jwt'))
export class UsersController {
  constructor(private readonly users: UsersService) {}
  @Get(':id')
  findOne(@Param('id') id: string) { return this.users.find(id); }
  @Post()
  @Roles('admin')
  create(@Body() dto: any) { return this.users.create(dto); }
}""",
    "src/users/users.service.ts": """import { Injectable } from '@nestjs/common';
@Injectable()
export class UsersService {
  find(id: string) { return id; }
  create(dto: any) { return dto; }
}""",
    "src/stats/stats.controller.ts": """import { Controller, Get, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
@Controller({ path: 'stats', version: '1' })
export class StatsController {
  @Get('daily')
  @UseGuards(ThrottlerGuard)
  daily() { return []; }
}""",
}


def test_nestjs_controllers_and_guards(tmp_path):
    g = pipeline.build(project(tmp_path, NEST))
    eps = {n["name"] for n in g["nodes"] if n["kind"] == "endpoint"}
    assert {"GET /api/users/:id", "POST /api/users", "GET /api/stats/daily"} <= eps
    assert node(g, "POST /api/users")["access"] == "admin only"
    assert node(g, "GET /api/users/:id")["access"] == "Signed in"
    assert no_auth(g) == ["ep:GET /api/stats/daily"]  # a rate limit is not a sign-in check
    assert ("GET /api/users/:id", "handles", "UsersController.findOne") in names(g)


def test_nestjs_global_guard_and_public_routes(tmp_path):
    files = dict(NEST)
    files["src/app.module.ts"] = """import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './auth/jwt.guard';
@Module({ providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }] })
export class AppModule {}"""
    files["src/health.controller.ts"] = """import { Controller, Get } from '@nestjs/common';
import { Public } from './auth/public';
@Controller('health')
export class HealthController {
  @Public()
  @Get()
  ok() { return 'ok'; }
  @Get('deep')
  deep() { return 'ok'; }
}"""
    g = pipeline.build(project(tmp_path, files))
    assert no_auth(g) == []  # the global guard covers stats too; @Public() health is open on purpose
    assert node(g, "GET /api/health")["public"] is True
    assert "JwtAuthGuard (global)" in node(g, "GET /api/health/deep")["guards"]


def test_nestjs_request_data_reaches_dangerous_calls(tmp_path):
    files = {
        "src/search.controller.ts": """import { Controller, Get, Post, Query, Body, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { exec } from 'child_process';
@Controller('search')
@UseGuards(AuthGuard('jwt'))
export class SearchController {
  constructor(private readonly db: any) {}
  @Get()
  find(@Query('q') q: string) { return this.db.query(`SELECT * FROM items WHERE name = '${q}'`); }
  @Post('run')
  run(@Body('cmd') cmd: string) { exec(cmd); }
  @Post('typed')
  typed(@Body() dto: CreateItemDto) { return this.db.collection('items').find(dto); }
}"""
    }
    g = pipeline.build(project(tmp_path, files))
    got = {(f["rule"], f["severity"]) for f in g["findings"] if f["rule"].startswith("security.") and f["rule"] != "security.no-auth-check"}
    rules_found = {r for r, _ in got}
    assert any("sql" in r for r in rules_found), got
    assert any("command" in r or "shell" in r for r in rules_found), got
    assert not any("nosql" in r for r in rules_found), got  # a validated DTO is not a raw object
